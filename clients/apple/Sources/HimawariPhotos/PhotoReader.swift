#if canImport(Vision)
import CoreGraphics
import Foundation
import HimawariCore
import Vision

public enum PhotoReader {
    static let scenePrecision: Float = 0.1
    static let sceneRecall: Float = 0.8

    private static let lane = PictureLane("photo-reader", qos: .unspecified)

    public static func sceneNames() async throws -> [String] {
        try await lane.run { try VNClassifyImageRequest().supportedIdentifiers().sorted() }
    }

    public static func read(_ image: CGImage, orientation: CGImagePropertyOrientation = .up, preferredLanguages: [String] = Locale.preferredLanguages) async throws -> PhotoReadout {
        try await lane.run { try recognize(image, orientation, preferredLanguages) }
    }

    public static func wordsBlockingThisThread(in image: CGImage, preferredLanguages: [String] = Locale.preferredLanguages) throws -> String {
        assert(withUnsafeCurrentTask { $0 == nil }, "blocking on Vision inside a task can use up the threads Vision waits for")
        return try lane.queue.sync {
            let words = try textRequest(preferredLanguages)
            try lane.look(with: VNImageRequestHandler(cgImage: image), for: [words])
            return text(words)
        }
    }

    private static func recognize(_ image: CGImage, _ orientation: CGImagePropertyOrientation, _ preferredLanguages: [String]) throws -> PhotoReadout {
        let words = try textRequest(preferredLanguages)
        let scenes = VNClassifyImageRequest()
        try lane.look(with: VNImageRequestHandler(cgImage: image, orientation: orientation), for: [words, scenes])
        let seen = (scenes.results ?? []).filter { $0.hasMinimumPrecision(scenePrecision, forRecall: sceneRecall) }
        return PhotoReadout(
            text: text(words),
            scenes: Dictionary(seen.map { ($0.identifier, Double($0.confidence)) }, uniquingKeysWith: max)
        )
    }

    private static func textRequest(_ preferredLanguages: [String]) throws -> VNRecognizeTextRequest {
        let words = VNRecognizeTextRequest()
        words.recognitionLevel = .accurate
        words.recognitionLanguages = PhotoSearch.languages(try words.supportedRecognitionLanguages(), preferred: preferredLanguages)
        words.automaticallyDetectsLanguage = true
        return words
    }

    private static func text(_ words: VNRecognizeTextRequest) -> String {
        (words.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }
}
#endif
