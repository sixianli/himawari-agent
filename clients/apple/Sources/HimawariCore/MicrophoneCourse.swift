public struct MicrophoneCourse: Sendable, Equatable {
    public enum Way: String, Sendable {
        case processed
        case direct
    }

    public enum Step: Sendable, Equatable {
        case build(Way)
        case restart
        case hears
        case deaf
    }

    public private(set) var way: Way
    public private(set) var hears = false
    public private(set) var restarts = 0
    public private(set) var trouble: String?
    private let patienceMs: Int
    private let retryMs: Int
    private var silentMs = 0
    private var sinceTryMs = 0
    private var arrived = false
    private var broken = false
    private var gaveUp = false

    public init(way: Way, patienceMs: Int = 2_500, retryMs: Int = 300) {
        self.way = way
        self.patienceMs = patienceMs
        self.retryMs = retryMs
    }

    public var report: String {
        let sound = hears ? "heard" : arrived ? "zeros" : "nothing"
        return ([way.rawValue, sound, "restarts", "\(restarts)"] + (trouble.map { [$0] } ?? [])).joined(separator: "-")
    }

    public mutating func failed(_ trouble: String) -> Step? {
        self.trouble = trouble
        lose()
        broken = true
        sinceTryMs = 0
        return way == .processed ? turnDirect() : nil
    }

    public mutating func tick(_ samples: [Float], passedMs: Int, muted: Bool, running: Bool) -> Step? {
        sinceTryMs += passedMs
        if !samples.isEmpty { arrived = true }
        if samples.contains(where: { $0 != 0 }), !hears {
            hears = true
            broken = false
            silentMs = 0
            return .hears
        }
        if !running, !broken { lose() }
        if !hears, !muted { silentMs += passedMs }
        if silentMs >= patienceMs {
            if way == .processed { return turnDirect() }
            if !gaveUp {
                gaveUp = true
                return .deaf
            }
        }
        guard !running, sinceTryMs >= retryMs else { return nil }
        sinceTryMs = 0
        if broken { return .build(way) }
        restarts += 1
        return .restart
    }

    private mutating func lose() {
        guard hears else { return }
        hears = false
        arrived = false
        gaveUp = false
        silentMs = 0
    }

    private mutating func turnDirect() -> Step {
        way = .direct
        silentMs = 0
        sinceTryMs = 0
        arrived = false
        broken = false
        return .build(.direct)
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
