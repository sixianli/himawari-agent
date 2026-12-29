#if canImport(Vision)
import CoreGraphics
import Foundation
import HimawariCore
import Vision

public enum PhotoReader {
    static let scenePrecision: Float = 0.1
    static let sceneRecall: Float = 0.8

    public static func sceneNames() throws -> [String] {
        try VNClassifyImageRequest().supportedIdentifiers().sorted()
    }

    public static func read(_ image: CGImage, orientation: CGImagePropertyOrientation = .up, preferredLanguages: [String] = Locale.preferredLanguages) throws -> PhotoReadout {
        let words = VNRecognizeTextRequest()
        words.recognitionLevel = .accurate
        words.recognitionLanguages = PhotoSearch.languages(try words.supportedRecognitionLanguages(), preferred: preferredLanguages)
        words.automaticallyDetectsLanguage = true
        let scenes = VNClassifyImageRequest()
        try VNImageRequestHandler(cgImage: image, orientation: orientation).perform([words, scenes])
        let lines = (words.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        let seen = (scenes.results ?? []).filter { $0.hasMinimumPrecision(scenePrecision, forRecall: sceneRecall) }
        return PhotoReadout(
            text: lines.joined(separator: "\n"),
            scenes: Dictionary(seen.map { ($0.identifier, Double($0.confidence)) }, uniquingKeysWith: max)
        )
    }
}
#endif
