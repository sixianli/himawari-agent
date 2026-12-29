public struct MicrophoneWatch: Sendable, Equatable {
    public enum Finding: Sendable, Equatable {
        case hears
        case silent
    }

    private let patienceMs: Int
    private var silentMs = 0
    private var found = false

    public init(patienceMs: Int = 3_000) {
        self.patienceMs = patienceMs
    }

    public mutating func read(_ samples: [Float], passedMs: Int, muted: Bool) -> Finding? {
        guard !found else { return nil }
        if muted {
            silentMs = 0
            return nil
        }
        if samples.contains(where: { $0 != 0 }) {
            found = true
            return .hears
        }
        silentMs += passedMs
        guard silentMs >= patienceMs else { return nil }
        found = true
        return .silent
    }
}

public struct VoiceGearCondition: Sendable, Equatable {
    public var microphone: String
    public var words: String

    public init(microphone: String = "opening", words: String = "preparing") {
        self.microphone = Self.plain(microphone)
        self.words = Self.plain(words)
    }

    public static let longest = 128

    public static func plain(_ text: String) -> String {
        let kept = text.unicodeScalars.map { scalar in
            scalar.isASCII && (scalar.properties.isAlphabetic || scalar.properties.numericType != nil) ? Character(scalar) : "-"
        }
        let trimmed = String(kept.drop { $0 == "-" }.prefix(longest))
        return trimmed.isEmpty ? "unknown" : trimmed
    }
}
