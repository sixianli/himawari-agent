import Foundation

public struct BrowserSight: Sendable, Equatable {
    public enum Phase: String, Sendable, Equatable {
        case idle
        case opening
        case shown
        case unanswered
        case failed
        case refused
        case needsYou = "needs_you"
    }

    public struct Loading: Sendable, Equatable {
        public let site: String
        public let waited: TimeInterval

        public init(site: String, waited: TimeInterval) {
            self.site = site
            self.waited = waited
        }
    }

    public enum Shape: String, Sendable, Equatable {
        case phone
        case desk
    }

    public let phase: Phase
    public let site: String
    public let waited: TimeInterval
    public let attempt: Int
    public let slowAfter: TimeInterval?
    public let why: String?
    public let loading: Loading?
    public let shape: Shape?
    public let himawariWaits: Bool
    public let url: String?

    public init(phase: Phase, site: String = "", waited: TimeInterval = 0, attempt: Int = 1, slowAfter: TimeInterval? = nil, why: String? = nil, loading: Loading? = nil, shape: Shape? = nil, himawariWaits: Bool = false, url: String? = nil) {
        self.phase = phase
        self.site = site
        self.waited = waited
        self.attempt = attempt
        self.slowAfter = slowAfter
        self.why = why
        self.loading = loading
        self.shape = shape
        self.himawariWaits = himawariWaits
        self.url = url
    }

    public var hasPicture: Bool {
        switch phase {
        case .shown, .needsYou: true
        case .refused: why != Self.refusedLately
        case .idle, .opening, .unanswered, .failed: false
        }
    }

    public static let refusedLately = "lately"

    static func decode(_ value: Any?) -> BrowserSight? {
        guard let object = value as? [String: Any],
              let phase = (object["phase"] as? String).flatMap(Phase.init(rawValue:))
        else { return nil }
        let loading = object["loading"] as? [String: Any]
        return BrowserSight(
            phase: phase,
            site: object["site"] as? String ?? "",
            waited: seconds(object["ms"]) ?? 0,
            attempt: object["attempt"] as? Int ?? 1,
            slowAfter: seconds(object["slowMs"]),
            why: object["why"] as? String,
            loading: loading.map { Loading(site: $0["site"] as? String ?? "", waited: seconds($0["ms"]) ?? 0) },
            shape: (object["shape"] as? String).flatMap(Shape.init(rawValue:)),
            himawariWaits: object["himawariWaits"] as? Bool ?? false,
            url: object["url"] as? String
        )
    }

    private static func seconds(_ value: Any?) -> TimeInterval? {
        guard let milliseconds = (value as? NSNumber)?.doubleValue, milliseconds.isFinite, milliseconds >= 0 else { return nil }
        return milliseconds / 1000
    }
}
