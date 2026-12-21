import Foundation
import Vision
import ImageIO

// Use a single Vision session for all sampled midpoints. Rotation is clockwise.
let turns: [CGImagePropertyOrientation] = [.up, .right, .down, .left]
var areas = [[Double]]()
for arg in CommandLine.arguments.dropFirst() {
    autoreleasepool {
        let url = URL(fileURLWithPath: arg)
        let votes = turns.map { direction -> Double in
            let request = VNDetectFaceRectanglesRequest()
            let handler = VNImageRequestHandler(url: url, orientation: direction)
            do { try handler.perform([request]) } catch { exit(1) }
            return request.results?.map { Double($0.boundingBox.width * $0.boundingBox.height) }.max() ?? 0
        }
        areas.append(votes)
    }
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: areas))

