import Foundation
import ImageIO
import Vision

struct Line: Encodable {
    let text: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

let data = FileHandle.standardInput.readDataToEndOfFile()
guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let frame = CGImageSourceCreateImageAtIndex(source, 0, nil),
      let image = frame.cropping(to: CGRect(x: 0, y: 0, width: frame.width, height: frame.height / 2)) else {
    exit(1)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: image).perform([request])
let lines = (request.results ?? []).compactMap { observation -> Line? in
    guard let candidate = observation.topCandidates(1).first else { return nil }
    let box = observation.boundingBox
    return Line(text: candidate.string, x: box.minX, y: (1 - box.maxY) / 2,
                width: box.width, height: box.height / 2)
}
FileHandle.standardOutput.write(try JSONEncoder().encode(lines))
