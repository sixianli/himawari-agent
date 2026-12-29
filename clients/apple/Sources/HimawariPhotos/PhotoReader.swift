#if canImport(Vision)
import CoreGraphics
import Dispatch
import Foundation
import HimawariCore
import Vision

public enum PhotoReader {
    static let scenePrecision: Float = 0.1
    static let sceneRecall: Float = 0.8

    private static let oneAtATime = DispatchQueue(label: "himawari.photo-reader")

    public static func sceneNames() async throws -> [String] {
        try await outsideTasks { try VNClassifyImageRequest().supportedIdentifiers().sorted() }
    }

    public static func read(_ image: CGImage, orientation: CGImagePropertyOrientation = .up, preferredLanguages: [String] = Locale.preferredLanguages) async throws -> PhotoReadout {
        try await outsideTasks { try recognize(image, orientation, preferredLanguages) }
    }

    private static func outsideTasks<Answer: Sendable>(_ work: @escaping @Sendable () throws -> Answer) async throws -> Answer {
        try await withCheckedThrowingContinuation { waiting in
            oneAtATime.async { waiting.resume(with: Result(catching: work)) }
        }
    }

    private static func recognize(_ image: CGImage, _ orientation: CGImagePropertyOrientation, _ preferredLanguages: [String]) throws -> PhotoReadout {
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
