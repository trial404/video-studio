import Foundation
import AVFoundation
import Vision
import CoreImage
import CoreVideo

// Native macOS 15 Apple Silicon Neural Engine Video Subject & Person Masker
// Properly scales full frame (zero cropping!), supports --start/--max-sec (0 = full clip),
// exact PTS sync from first decoded frame, ROI zoom-crop tracking for distant subjects,
// and live NDJSON progress.
// Modes:
//   auto-person   -> VNGeneratePersonSegmentationRequest (.accurate) with ROI zoom-crop tracking
//   click-subject -> VNGenerateForegroundInstanceMaskRequest (click (x,y) on ANY object/subject, tracks smoothly!)

struct Args {
    var input = ""
    var output = ""
    var mode = "auto-person"
    var clickX: Float = 0.5
    var clickY: Float = 0.5
    var startSec: Double = 0.0
    var maxSec: Double = 15.0
}

func parseArgs() -> Args {
    var a = Args()
    let argv = CommandLine.arguments
    var i = 1
    while i < argv.count {
        let k = argv[i]
        let v = (i + 1 < argv.count) ? argv[i + 1] : ""
        switch k {
        case "--input": a.input = v; i += 2
        case "--output": a.output = v; i += 2
        case "--mode": a.mode = v; i += 2
        case "--x": a.clickX = Float(v) ?? 0.5; i += 2
        case "--y": a.clickY = Float(v) ?? 0.5; i += 2
        case "--start": a.startSec = max(0.0, Double(v) ?? 0.0); i += 2
        case "--max-sec":
            let parsed = Double(v) ?? 15.0
            a.maxSec = parsed <= 0.0 ? 0.0 : max(1.0, parsed)
            i += 2
        default: i += 1
        }
    }
    return a
}

func fail(_ msg: String) -> Never {
    let clean = msg.replacingOccurrences(of: "\"", with: "'")
    fputs("{\"event\":\"error\",\"ok\":false,\"error\":\"\(clean)\"}\n", stderr)
    exit(1)
}

func emitLine(_ json: String) {
    print(json)
    fflush(stdout)
}

// All normalized coordinates are TOP-LEFT origin [0..1] (matching CVPixelBuffer row 0 = top).
struct MaskStats {
    var coverage: Double = 0.0
    var cx: Float = 0.5
    var cy: Float = 0.5
    var minX: Float = 0.0
    var minY: Float = 0.0
    var maxX: Float = 0.0
    var maxY: Float = 0.0
    var hits: Int = 0
    var hasBox: Bool { hits >= 3 && maxX > minX && maxY > minY }
}

struct TrackBox {
    var minX: Float
    var minY: Float
    var maxX: Float
    var maxY: Float
    var cx: Float
    var cy: Float
    var vx: Float = 0.0
    var vy: Float = 0.0
    var cov: Double = 0.0
    var missedFrames: Int = 0

    var w: Float { max(0.01, maxX - minX) }
    var h: Float { max(0.01, maxY - minY) }
}

struct RoiRect {
    let pxX0: Int
    let pxY0Top: Int
    let roiW: Int
    let roiH: Int
    let rx0: Double
    let ry0: Double
    let rw: Double
    let rh: Double
    var rx1: Double { rx0 + rw }
    var ry1: Double { ry0 + rh }
}

func maskStats(buffer: CVPixelBuffer) -> MaskStats {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    let w = CVPixelBufferGetWidth(buffer)
    let h = CVPixelBufferGetHeight(buffer)
    let bpr = CVPixelBufferGetBytesPerRow(buffer)
    guard let base = CVPixelBufferGetBaseAddress(buffer), w > 0, h > 0 else { return MaskStats() }
    let fmt = CVPixelBufferGetPixelFormatType(buffer)
    // Higher-density grid so distant small subjects (~0.3% of frame) are reliably sampled
    let step = max(1, min(w, h) / 160)
    var sx = 0.0, sy = 0.0, hit = 0, tot = 0
    var minXi = w, maxXi = -1, minYi = h, maxYi = -1
    let invW = 1.0 / Double(w)
    let invH = 1.0 / Double(h)

    for y in stride(from: 0, to: h, by: step) {
        let row = base.advanced(by: y * bpr)
        for x in stride(from: 0, to: w, by: step) {
            tot += 1
            var v: Float = 0
            if fmt == kCVPixelFormatType_OneComponent32Float {
                v = row.assumingMemoryBound(to: Float.self)[x]
            } else if fmt == kCVPixelFormatType_OneComponent8 {
                v = Float(row.assumingMemoryBound(to: UInt8.self)[x]) / 255.0
            }
            if v > 0.45 {
                hit += 1
                sx += Double(x) * invW
                sy += Double(y) * invH
                if x < minXi { minXi = x }
                if x > maxXi { maxXi = x }
                if y < minYi { minYi = y }
                if y > maxYi { maxYi = y }
            }
        }
    }
    let cov = tot > 0 ? (Double(hit) / Double(tot)) : 0.0
    if hit < 1 { return MaskStats() }
    return MaskStats(
        coverage: cov,
        cx: Float(sx / Double(hit)),
        cy: Float(sy / Double(hit)),
        minX: Float(Double(minXi) * invW),
        minY: Float(Double(minYi) * invH),
        maxX: Float(Double(min(w, maxXi + step)) * invW),
        maxY: Float(Double(min(h, maxYi + step)) * invH),
        hits: hit
    )
}

func maskPixelValue(buffer: CVPixelBuffer, nx: Float, ny: Float) -> Float {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    let w = CVPixelBufferGetWidth(buffer)
    let h = CVPixelBufferGetHeight(buffer)
    let bpr = CVPixelBufferGetBytesPerRow(buffer)
    guard let base = CVPixelBufferGetBaseAddress(buffer), w > 0, h > 0 else { return 0 }
    let px = max(0, min(w - 1, Int(nx * Float(w))))
    let py = max(0, min(h - 1, Int(ny * Float(h))))
    let fmt = CVPixelBufferGetPixelFormatType(buffer)
    // Sample a small neighborhood around click point so clicking near edge still hits
    var best: Float = 0
    for dy in -4...4 {
        let yy = max(0, min(h - 1, py + dy))
        let row = base.advanced(by: yy * bpr)
        for dx in -4...4 {
            let xx = max(0, min(w - 1, px + dx))
            var v: Float = 0
            if fmt == kCVPixelFormatType_OneComponent32Float {
                v = row.assumingMemoryBound(to: Float.self)[xx]
            } else if fmt == kCVPixelFormatType_OneComponent8 {
                v = Float(row.assumingMemoryBound(to: UInt8.self)[xx]) / 255.0
            }
            if v > best { best = v }
        }
    }
    return best
}

func mapRoiStatsToFull(_ st: MaskStats, roi: RoiRect) -> MaskStats {
    if st.hits < 1 { return MaskStats() }
    return MaskStats(
        coverage: st.coverage * (roi.rw * roi.rh),
        cx: Float(roi.rx0 + Double(st.cx) * roi.rw),
        cy: Float(roi.ry0 + Double(st.cy) * roi.rh),
        minX: Float(roi.rx0 + Double(st.minX) * roi.rw),
        minY: Float(roi.ry0 + Double(st.minY) * roi.rh),
        maxX: Float(roi.rx0 + Double(st.maxX) * roi.rw),
        maxY: Float(roi.ry0 + Double(st.maxY) * roi.rh),
        hits: st.hits
    )
}

func updateTrackBox(_ prev: TrackBox?, with st: MaskStats) -> TrackBox? {
    guard st.hasBox else { return prev }
    if var b = prev {
        let rawDx = st.cx - b.cx
        let rawDy = st.cy - b.cy
        let stepDist = hypot(rawDx, rawDy)
        // Exponentially smooth velocity while guarding against outlier jumps
        if stepDist < 0.25 {
            let clampedDx = max(-0.08, min(0.08, rawDx))
            let clampedDy = max(-0.08, min(0.08, rawDy))
            b.vx = b.vx * 0.65 + clampedDx * 0.35
            b.vy = b.vy * 0.65 + clampedDy * 0.35
        } else {
            b.vx *= 0.3
            b.vy *= 0.3
        }
        b.minX = st.minX
        b.minY = st.minY
        b.maxX = st.maxX
        b.maxY = st.maxY
        b.cx = st.cx
        b.cy = st.cy
        b.cov = st.coverage
        b.missedFrames = 0
        return b
    }
    return TrackBox(
        minX: st.minX,
        minY: st.minY,
        maxX: st.maxX,
        maxY: st.maxY,
        cx: st.cx,
        cy: st.cy,
        vx: 0.0,
        vy: 0.0,
        cov: st.coverage,
        missedFrames: 0
    )
}

func computeRoiRect(for box: TrackBox, fullW: Int, fullH: Int) -> RoiRect {
    let predCx = max(0.0, min(1.0, Double(box.cx + box.vx)))
    let predCy = max(0.0, min(1.0, Double(box.cy + box.vy)))
    let subjMaxPx = max(Double(box.w) * Double(fullW), Double(box.h) * Double(fullH))
    let missBoost = 1.0 + 0.15 * Double(min(box.missedFrames, 4))
    let rawSide = subjMaxPx * 2.8 * missBoost
    let minSide = min(360, min(fullW, fullH))
    let maxSide = max(minSide, min(Int(round(0.65 * Double(fullW))), min(fullW, fullH)))
    let clampedSide = max(minSide, min(maxSide, Int(round(rawSide))))
    // Round to multiple of 16 (even) to maximize IOSurface buffer reuse
    var roiSide = ((clampedSide + 8) / 16) * 16
    roiSide = max(minSide, min(maxSide, roiSide))
    roiSide = (roiSide / 2) * 2

    let roiW = min(fullW, max(64, roiSide))
    let roiH = min(fullH, max(64, roiSide))

    let pxX0 = max(0, min(fullW - roiW, Int(round(predCx * Double(fullW) - Double(roiW) * 0.5))))
    let pxY0Top = max(0, min(fullH - roiH, Int(round(predCy * Double(fullH) - Double(roiH) * 0.5))))

    return RoiRect(
        pxX0: pxX0,
        pxY0Top: pxY0Top,
        roiW: roiW,
        roiH: roiH,
        rx0: Double(pxX0) / Double(fullW),
        ry0: Double(pxY0Top) / Double(fullH),
        rw: Double(roiW) / Double(fullW),
        rh: Double(roiH) / Double(fullH)
    )
}

let args = parseArgs()
if args.input.isEmpty || args.output.isEmpty {
    fail("Missing --input or --output")
}

let tStart = CFAbsoluteTimeGetCurrent()
let inURL = URL(fileURLWithPath: args.input)
let outURL = URL(fileURLWithPath: args.output)
try? FileManager.default.removeItem(at: outURL)

let asset = AVURLAsset(url: inURL)
guard let track = asset.tracks(withMediaType: .video).first else {
    fail("No video track in input")
}

let totalDur = CMTimeGetSeconds(asset.duration)
let startSec = min(args.startSec, max(0.0, totalDur - 0.5))
let remainingSec = max(0.5, totalDur - startSec)
let spanSec = args.maxSec <= 0.0 ? remainingSec : min(args.maxSec, remainingSec)

let naturalSize = track.naturalSize
let prefTransform = track.preferredTransform
let transformedRect = CGRect(origin: .zero, size: naturalSize).applying(prefTransform)
let fullW = Int(round(abs(transformedRect.width)))
let fullH = Int(round(abs(transformedRect.height)))
// Output matte at crisp 540px short edge (full frame preserved via proper scale transform!)
let outScale = min(1.0, 540.0 / Double(min(fullW, fullH)))
let outW = max(64, (Int(round(Double(fullW) * outScale)) / 2) * 2)
let outH = max(64, (Int(round(Double(fullH) * outScale)) / 2) * 2)
let nominalFps = track.nominalFrameRate > 1 ? Double(track.nominalFrameRate) : 30.0
let targetFps: Double = min(nominalFps, 24.0) // 24fps matte is 2.5x faster on 60fps iPhone clips and smooth in WebGPU
let estTotalFrames = max(1, Int(round(spanSec * targetFps)))

// Build properly oriented full-frame video composition (ZERO cropping!)
let comp = AVMutableVideoComposition()
comp.renderSize = CGSize(width: fullW, height: fullH)
comp.frameDuration = CMTime(value: 1, timescale: Int32(round(targetFps)))

let instr = AVMutableVideoCompositionInstruction()
instr.timeRange = CMTimeRange(start: .zero, duration: asset.duration)
let layerInstr = AVMutableVideoCompositionLayerInstruction(assetTrack: track)
// Normalize preferredTransform origin to (0, 0)
let normTx = prefTransform.concatenating(
    CGAffineTransform(translationX: -transformedRect.origin.x, y: -transformedRect.origin.y)
)
layerInstr.setTransform(normTx, at: .zero)
instr.layerInstructions = [layerInstr]
comp.instructions = [instr]

let reader: AVAssetReader
do {
    reader = try AVAssetReader(asset: asset)
} catch {
    fail("AVAssetReader init failed: \(error)")
}
reader.timeRange = CMTimeRange(
    start: CMTime(seconds: startSec, preferredTimescale: 600),
    duration: CMTime(seconds: spanSec, preferredTimescale: 600)
)

let readerOutput = AVAssetReaderVideoCompositionOutput(
    videoTracks: [track],
    videoSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
)
readerOutput.videoComposition = comp
readerOutput.alwaysCopiesSampleData = false
reader.add(readerOutput)

let writer: AVAssetWriter
do {
    writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)
} catch {
    fail("AVAssetWriter init failed: \(error)")
}

let writerInput = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264,
    AVVideoWidthKey: outW,
    AVVideoHeightKey: outH,
    AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: 3_000_000,
        AVVideoMaxKeyFrameIntervalKey: 4,
    ]
])
writerInput.expectsMediaDataInRealTime = false

let adaptor = AVAssetWriterInputPixelBufferAdaptor(
    assetWriterInput: writerInput,
    sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: outW,
        kCVPixelBufferHeightKey as String: outH,
    ]
)
writer.add(writerInput)

guard reader.startReading() else {
    fail("Reader start failed: \(reader.error?.localizedDescription ?? "unknown")")
}
guard writer.startWriting() else {
    fail("Writer start failed: \(writer.error?.localizedDescription ?? "unknown")")
}
writer.startSession(atSourceTime: .zero)

let ciContext = CIContext(options: [.useSoftwareRenderer: false])
let personReq = VNGeneratePersonSegmentationRequest()
personReq.qualityLevel = .accurate
personReq.outputPixelFormat = kCVPixelFormatType_OneComponent8

var cachedRoiBuf: CVPixelBuffer? = nil
var cachedRoiW: Int = 0
var cachedRoiH: Int = 0

func getRoiBuffer(w: Int, h: Int) -> CVPixelBuffer? {
    if let buf = cachedRoiBuf, cachedRoiW == w, cachedRoiH == h {
        return buf
    }
    var pb: CVPixelBuffer? = nil
    let attrs: [CFString: Any] = [
        kCVPixelBufferCGImageCompatibilityKey: true,
        kCVPixelBufferCGBitmapContextCompatibilityKey: true,
        kCVPixelBufferMetalCompatibilityKey: true,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
    ]
    let status = CVPixelBufferCreate(
        kCFAllocatorDefault,
        w, h,
        kCVPixelFormatType_32BGRA,
        attrs as CFDictionary,
        &pb
    )
    guard status == kCVReturnSuccess, let created = pb else { return nil }
    cachedRoiBuf = created
    cachedRoiW = w
    cachedRoiH = h
    return created
}

func runClickSubject(
    handler: VNImageRequestHandler,
    targetX: Float,
    targetY: Float,
    minCov: Double,
    maxCov: Double
) -> (CVPixelBuffer, MaskStats)? {
    if #available(macOS 14.0, *) {
        let fgReq = VNGenerateForegroundInstanceMaskRequest()
        try? handler.perform([fgReq])
        if let obs = fgReq.results?.first {
            let allInstances = obs.allInstances
            var chosenSet = IndexSet()
            var bestDist: Float = 999.0
            var bestIdx: Int? = nil

            for idx in allInstances {
                if let singleBuf = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: idx), from: handler) {
                    let st = maskStats(buffer: singleBuf)
                    if st.coverage < minCov || st.coverage > maxCov { continue }
                    let valAtClick = maskPixelValue(buffer: singleBuf, nx: targetX, ny: targetY)
                    if valAtClick > 0.35 {
                        chosenSet.insert(idx)
                        break
                    }
                    let d = hypot(st.cx - targetX, st.cy - targetY)
                    if d < bestDist {
                        bestDist = d
                        bestIdx = idx
                    }
                }
            }
            if chosenSet.isEmpty, let bi = bestIdx, bestDist < 0.45 {
                chosenSet.insert(bi)
            }
            if !chosenSet.isEmpty,
               let outMaskBuf = try? obs.generateScaledMaskForImage(forInstances: chosenSet, from: handler) {
                let st = maskStats(buffer: outMaskBuf)
                if st.coverage >= minCov && st.coverage <= maxCov {
                    return (outMaskBuf, st)
                }
            }
        }
    }
    return nil
}

func runAutoPerson(
    handler: VNImageRequestHandler,
    minCov: Double
) -> (CVPixelBuffer, MaskStats)? {
    try? handler.perform([personReq])
    if let pb = personReq.results?.first?.pixelBuffer {
        let st = maskStats(buffer: pb)
        if st.coverage >= minCov && st.hasBox {
            return (pb, st)
        }
    }
    return nil
}

func runFgFallback(
    handler: VNImageRequestHandler,
    guideX: Float?,
    guideY: Float?,
    minCov: Double,
    maxCov: Double
) -> (CVPixelBuffer, MaskStats)? {
    if #available(macOS 14.0, *) {
        let fgReq = VNGenerateForegroundInstanceMaskRequest()
        try? handler.perform([fgReq])
        guard let obs = fgReq.results?.first, !obs.allInstances.isEmpty else { return nil }
        if let gx = guideX, let gy = guideY {
            var bestDist: Float = 999.0
            var bestIdx: Int? = nil
            for idx in obs.allInstances {
                if let singleBuf = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: idx), from: handler) {
                    let st = maskStats(buffer: singleBuf)
                    if st.coverage < minCov || st.coverage > maxCov { continue }
                    let d = hypot(st.cx - gx, st.cy - gy)
                    if d < bestDist {
                        bestDist = d
                        bestIdx = idx
                    }
                }
            }
            if let bi = bestIdx, bestDist < 0.35,
               let outMaskBuf = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: bi), from: handler) {
                let st = maskStats(buffer: outMaskBuf)
                if st.coverage >= minCov && st.coverage <= maxCov {
                    return (outMaskBuf, st)
                }
            }
            return nil
        }
        if let outMaskBuf = try? obs.generateScaledMaskForImage(forInstances: obs.allInstances, from: handler) {
            let st = maskStats(buffer: outMaskBuf)
            if st.coverage >= minCov && st.coverage <= maxCov {
                return (outMaskBuf, st)
            }
        }
    }
    return nil
}

func runRoiPass(
    pxBuf: CVPixelBuffer,
    box: TrackBox,
    mode: String,
    trackX: Float,
    trackY: Float
) -> (CVPixelBuffer, MaskStats, RoiRect)? {
    let roi = computeRoiRect(for: box, fullW: fullW, fullH: fullH)
    guard let roiBuf = getRoiBuffer(w: roi.roiW, h: roi.roiH) else { return nil }

    // IMPORTANT: CVPixelBuffer y=0 is TOP, CoreImage CIImage y=0 is BOTTOM!
    let ciCropY = fullH - roi.pxY0Top - roi.roiH
    let ciCropRect = CGRect(x: roi.pxX0, y: ciCropY, width: roi.roiW, height: roi.roiH)
    let srcCI = CIImage(cvPixelBuffer: pxBuf)
    let roiCI = srcCI
        .cropped(to: ciCropRect)
        .transformed(by: CGAffineTransform(translationX: -CGFloat(roi.pxX0), y: -CGFloat(ciCropY)))
    ciContext.render(roiCI, to: roiBuf)

    let roiHandler = VNImageRequestHandler(cvPixelBuffer: roiBuf, options: [:])
    let predFullX = max(0.0, min(1.0, box.cx + box.vx))
    let predFullY = max(0.0, min(1.0, box.cy + box.vy))
    let localX = max(0.0, min(1.0, Float((Double(predFullX) - roi.rx0) / roi.rw)))
    let localY = max(0.0, min(1.0, Float((Double(predFullY) - roi.ry0) / roi.rh)))

    // Inside ROI crop, require roiCov > 0.015 (1.5% of the zoomed crop) for clean subject lock
    let roiMinCov = 0.015

    if mode == "click-subject" {
        let clickLocalX = max(0.0, min(1.0, Float((Double(trackX) - roi.rx0) / roi.rw)))
        let clickLocalY = max(0.0, min(1.0, Float((Double(trackY) - roi.ry0) / roi.rh)))
        if let (mb, rst) = runClickSubject(handler: roiHandler, targetX: clickLocalX, targetY: clickLocalY, minCov: roiMinCov, maxCov: 0.75) {
            return (mb, mapRoiStatsToFull(rst, roi: roi), roi)
        }
        if let (mb, rst) = runAutoPerson(handler: roiHandler, minCov: roiMinCov) {
            return (mb, mapRoiStatsToFull(rst, roi: roi), roi)
        }
    } else {
        if let (mb, rst) = runAutoPerson(handler: roiHandler, minCov: roiMinCov) {
            return (mb, mapRoiStatsToFull(rst, roi: roi), roi)
        }
        // Fallback inside ROI to foreground instance centered near predicted subject
        if let (mb, rst) = runFgFallback(handler: roiHandler, guideX: localX, guideY: localY, minCov: roiMinCov, maxCov: 0.55) {
            return (mb, mapRoiStatsToFull(rst, roi: roi), roi)
        }
    }
    return nil
}

var actualStartSec: Double? = nil
var lastRelSec: Double = 0.0
var trackX: Float = args.clickX
var trackY: Float = args.clickY
var prevBox: TrackBox? = nil
var framesProcessed = 0
var framesWithMask = 0
var avgCoverage = 0.0

emitLine("{\"event\":\"progress\",\"frame\":0,\"total\":\(estTotalFrames),\"pct\":0,\"fps\":0,\"coveragePct\":0}")

while let sample = readerOutput.copyNextSampleBuffer() {
    let rawPts = CMSampleBufferGetPresentationTimeStamp(sample)
    let rawSec = CMTimeGetSeconds(rawPts)
    if actualStartSec == nil && rawSec.isFinite {
        actualStartSec = rawSec
    }
    let relSec = max(0.0, rawSec - (actualStartSec ?? startSec))
    lastRelSec = relSec
    let relPts = CMTime(seconds: relSec, preferredTimescale: 600)
    guard let pxBuf = CMSampleBufferGetImageBuffer(sample) else { continue }

    var maskBufOpt: CVPixelBuffer? = nil
    var maskRoiOpt: RoiRect? = nil
    var fullStatsOpt: MaskStats? = nil

    let shouldTryRoiFirst: Bool
    if let pb = prevBox {
        shouldTryRoiFirst = (pb.cov < 0.06) || (pb.missedFrames > 0)
    } else {
        shouldTryRoiFirst = false
    }

    if shouldTryRoiFirst, let box = prevBox {
        if let (mb, fst, roi) = runRoiPass(pxBuf: pxBuf, box: box, mode: args.mode, trackX: trackX, trackY: trackY) {
            maskBufOpt = mb
            maskRoiOpt = roi
            fullStatsOpt = fst
        }
    }

    // If ROI didn't run or missed, run full-frame Vision
    if maskBufOpt == nil {
        let handler = VNImageRequestHandler(cvPixelBuffer: pxBuf, options: [:])
        if args.mode == "click-subject" {
            if let (mb, st) = runClickSubject(handler: handler, targetX: trackX, targetY: trackY, minCov: 0.0005, maxCov: 0.85) {
                maskBufOpt = mb
                fullStatsOpt = st
            } else if let (mb, st) = runAutoPerson(handler: handler, minCov: 0.0005) {
                maskBufOpt = mb
                fullStatsOpt = st
            }
        } else {
            if let (mb, st) = runAutoPerson(handler: handler, minCov: 0.0005) {
                maskBufOpt = mb
                fullStatsOpt = st
            } else if !shouldTryRoiFirst, let box = prevBox,
                      let (mb, fst, roi) = runRoiPass(pxBuf: pxBuf, box: box, mode: args.mode, trackX: trackX, trackY: trackY) {
                // Subject was >=6% last frame, full-frame missed -> try ROI fallback before fgReq
                maskBufOpt = mb
                maskRoiOpt = roi
                fullStatsOpt = fst
            } else if let (mb, st) = runFgFallback(
                handler: handler,
                guideX: prevBox?.cx,
                guideY: prevBox?.cy,
                minCov: 0.0005,
                maxCov: 0.80
            ) {
                maskBufOpt = mb
                fullStatsOpt = st
            }
        }
    }

    var cov = 0.0
    if let fst = fullStatsOpt, fst.coverage > 0.0005 {
        cov = fst.coverage
        framesWithMask += 1
        avgCoverage += cov
        prevBox = updateTrackBox(prevBox, with: fst)
        trackX = trackX * 0.35 + fst.cx * 0.65
        trackY = trackY * 0.35 + fst.cy * 0.65
    } else {
        if var b = prevBox {
            b.missedFrames += 1
            b.vx *= 0.5
            b.vy *= 0.5
            prevBox = b.missedFrames > 18 ? nil : b
        }
    }

    var outBufOpt: CVPixelBuffer?
    guard let pool = adaptor.pixelBufferPool else { continue }
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &outBufOpt)
    guard let outBuf = outBufOpt else { continue }

    let targetRect = CGRect(x: 0, y: 0, width: outW, height: outH)
    let blackBg = CIImage(color: .black).cropped(to: targetRect)
    let finalCI: CIImage

    if let mb = maskBufOpt {
        let m = CIImage(cvPixelBuffer: mb)
        if let roi = maskRoiOpt {
            // Place ROI matte back at its exact normalized rectangle in CoreImage bottom-left coords!
            let dstX = CGFloat(roi.rx0) * CGFloat(outW)
            let dstW = CGFloat(roi.rw) * CGFloat(outW)
            let dstY = CGFloat(1.0 - roi.ry1) * CGFloat(outH)
            let dstH = CGFloat(roi.rh) * CGFloat(outH)
            let sx = dstW / max(1.0, m.extent.width)
            let sy = dstH / max(1.0, m.extent.height)
            let placed = m
                .transformed(by: CGAffineTransform(translationX: -m.extent.origin.x, y: -m.extent.origin.y))
                .transformed(by: CGAffineTransform(scaleX: sx, y: sy))
                .transformed(by: CGAffineTransform(translationX: dstX, y: dstY))
                .cropped(to: CGRect(x: dstX, y: dstY, width: dstW, height: dstH))
            finalCI = placed.composited(over: blackBg).cropped(to: targetRect)
        } else {
            let sx = CGFloat(outW) / max(1.0, m.extent.width)
            let sy = CGFloat(outH) / max(1.0, m.extent.height)
            finalCI = m
                .transformed(by: CGAffineTransform(translationX: -m.extent.origin.x, y: -m.extent.origin.y))
                .transformed(by: CGAffineTransform(scaleX: sx, y: sy))
                .cropped(to: targetRect)
        }
    } else {
        finalCI = blackBg
    }

    ciContext.render(finalCI, to: outBuf)
    while !writerInput.isReadyForMoreMediaData {
        usleep(1500)
    }
    adaptor.append(outBuf, withPresentationTime: relPts)
    framesProcessed += 1

    if framesProcessed % 8 == 0 {
        let dt = max(0.01, CFAbsoluteTimeGetCurrent() - tStart)
        let curFps = Double(framesProcessed) / dt
        let pct = min(99, Int(round(Double(framesProcessed) * 100.0 / Double(estTotalFrames))))
        emitLine("{\"event\":\"progress\",\"frame\":\(framesProcessed),\"total\":\(estTotalFrames),\"pct\":\(pct),\"fps\":\(String(format: "%.1f", curFps)),\"coveragePct\":\(String(format: "%.2f", cov * 100.0))}")
    }
}

writerInput.markAsFinished()
let sem = DispatchSemaphore(value: 0)
writer.finishWriting { sem.signal() }
sem.wait()

let elapsed = CFAbsoluteTimeGetCurrent() - tStart
let fps = Double(framesProcessed) / max(0.001, elapsed)
let meanCovPct = framesWithMask > 0 ? (avgCoverage / Double(framesWithMask)) * 100.0 : 0.0
let emittedStartSec = actualStartSec ?? startSec
let emittedDurSec = framesProcessed > 0 ? (lastRelSec + 1.0 / targetFps) : spanSec
emitLine("{\"event\":\"result\",\"ok\":true,\"mode\":\"\(args.mode)\",\"startSec\":\(String(format: "%.3f", emittedStartSec)),\"durationSec\":\(String(format: "%.3f", emittedDurSec)),\"width\":\(outW),\"height\":\(outH),\"frames\":\(framesProcessed),\"maskedFrames\":\(framesWithMask),\"coveragePct\":\(String(format: "%.2f", meanCovPct)),\"elapsedSec\":\(String(format: "%.2f", elapsed)),\"fps\":\(String(format: "%.1f", fps)),\"output\":\"\(args.output)\"}")
