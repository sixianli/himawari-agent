import Foundation

public enum ListenEvalSource: String, Codable, Sendable, CaseIterable {
    case owner
    case publicCorpus = "public"
    case synthetic
}

public struct ListenEvalClip: Codable, Sendable, Equatable {
    public let id: String
    public let file: String
    public let purpose: ListenEvalPurpose
    public let source: ListenEvalSource
    public let speaker: String
    public let language: String
    public let reference: String
    public let placement: ListenEvalPlacement
    public let condition: ListenEvalCondition
    public let route: AudioInputRoute
    public let inEar: Bool?

    public init(id: String, file: String, purpose: ListenEvalPurpose, source: ListenEvalSource, speaker: String, language: String, reference: String, placement: ListenEvalPlacement, condition: ListenEvalCondition, route: AudioInputRoute, inEar: Bool?) {
        self.id = id
        self.file = file
        self.purpose = purpose
        self.source = source
        self.speaker = speaker
        self.language = language
        self.reference = reference
        self.placement = placement
        self.condition = condition
        self.route = route
        self.inEar = inEar
    }
}

public struct ListenEvalPiece: Codable, Sendable, Equatable {
    public let at: Double
    public let start: Double
    public let text: String
    public let isFinal: Bool

    public init(at: Double, start: Double, text: String, isFinal: Bool) {
        self.at = at
        self.start = start
        self.text = text
        self.isFinal = isFinal
    }
}

public struct ListenEvalTranscript: Codable, Sendable, Equatable {
    public let engine: String
    public let locale: String
    public let pieces: [ListenEvalPiece]
    public let processingSeconds: Double

    public init(engine: String, locale: String, pieces: [ListenEvalPiece], processingSeconds: Double) {
        self.engine = engine
        self.locale = locale
        self.pieces = pieces
        self.processingSeconds = processingSeconds
    }

    public var text: String {
        pieces.filter(\.isFinal).map(\.text).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var speechSpan: ClosedRange<Double>? {
        let finals = pieces.filter(\.isFinal)
        guard let first = finals.map(\.start).min(), let last = finals.map(\.at).max(), last > first else { return nil }
        return first...last
    }
}

public struct ListenEvalObservation: Codable, Sendable, Equatable {
    public let clip: ListenEvalClip
    public let transcripts: [ListenEvalTranscript]
    public let speakerModel: String?
    public let speakerScore: Int?
    public let loudnessScore: Int?

    public init(clip: ListenEvalClip, transcripts: [ListenEvalTranscript], speakerModel: String?, speakerScore: Int?, loudnessScore: Int?) {
        self.clip = clip
        self.transcripts = transcripts
        self.speakerModel = speakerModel
        self.speakerScore = speakerScore
        self.loudnessScore = loudnessScore
    }
}
