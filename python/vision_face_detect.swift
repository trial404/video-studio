import Foundation
import Vision
import ImageIO

struct FaceResult: Encodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let conf: Double
}

struct BatchOutput: Encodable {
    let ok: Bool
    let visionErrors: Int
    let firstError: String?
    let faces: [String: FaceResult?]
}

func detectLargestFace(at path: String) -> (FaceResult?, String?) {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        return (nil, "Could not decode image at \(path)")
    }
    let request = VNDetectFaceRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return (nil, String(describing: error))
    }
    guard let results = request.results, !results.isEmpty else {
        return (nil, nil)
    }
    let best = results.max(by: { a, b in
        (a.boundingBox.width * a.boundingBox.height) < (b.boundingBox.width * b.boundingBox.height)
    })!
    let bb = best.boundingBox
    let x = max(0.0, min(1.0, Double(bb.origin.x)))
    let y = max(0.0, min(1.0, 1.0 - Double(bb.origin.y) - Double(bb.size.height)))
    let w = max(0.0, min(1.0, Double(bb.size.width)))
    let h = max(0.0, min(1.0, Double(bb.size.height)))
    let r = { (v: Double) -> Double in (v * 10000.0).rounded() / 10000.0 }
    return (FaceResult(x: r(x), y: r(y), w: r(w), h: r(h), conf: r(Double(best.confidence))), nil)
}

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: vision_face_detect <json_paths_file>\n", stderr)
    exit(2)
}

let listPath = CommandLine.arguments[1]
guard let data = try? Data(contentsOf: URL(fileURLWithPath: listPath)),
      let paths = try? JSONDecoder().decode([String].self, from: data) else {
    fputs("Failed to read JSON array from \(listPath)\n", stderr)
    exit(1)
}

var faces: [String: FaceResult?] = [:]
var errorCount = 0
var firstErr: String? = nil

for p in paths {
    let (res, err) = detectLargestFace(at: p)
    faces[p] = res
    if let e = err {
        errorCount += 1
        if firstErr == nil {
            firstErr = e
        }
    }
}

let out = BatchOutput(
    ok: paths.isEmpty || errorCount < paths.count,
    visionErrors: errorCount,
    firstError: firstErr,
    faces: faces
)

let encoder = JSONEncoder()
if let outData = try? encoder.encode(out),
   let outStr = String(data: outData, encoding: .utf8) {
    print(outStr)
} else {
    print("{\"ok\":false,\"visionErrors\":1,\"firstError\":\"encode failed\",\"faces\":{}}")
}
