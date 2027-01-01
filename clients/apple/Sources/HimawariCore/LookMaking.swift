import Foundation

public struct LookMaking: Codable, Equatable, Sendable {
    public static let longestWait: TimeInterval = 180

    public let company: String

    public init(company: String) {
        self.company = company
    }
}

public struct LookFrame: Codable, Equatable, Sendable {
    public let left: Double
    public let top: Double
    public let side: Double

    public init(left: Double, top: Double, side: Double) {
        self.left = left
        self.top = top
        self.side = side
    }

    public func inside(_ outer: LookFrame) -> LookFrame {
        LookFrame(left: outer.left + left * outer.side, top: outer.top + top * outer.side, side: side * outer.side)
    }
}

public struct FreshLook: Codable, Equatable, Sendable {
    public let look: HimawariLook
    public let frame: LookFrame

    public init(look: HimawariLook, frame: LookFrame) {
        self.look = look
        self.frame = frame
    }
}

public struct LivingLook: Equatable, Sendable {
    public let look: HimawariLook
    public let shown: ShownLook
    public let frame: LookFrame
}

public enum LookRefusal: String, Sendable {
    case someoneElses = "someone_elses_character"
    case realPerson = "real_person"
    case sexual
    case gory
}

public enum LookProblem: Error, Equatable, Sendable {
    case face
    case nothingThere
    case unreadable
    case offline
    case busy
    case monthUsedUp
    case unavailable
    case notDrawn
    case notAllowed(LookRefusal?)
    case left

    init(_ error: any Error) {
        switch error {
        case let problem as LookProblem: self = problem
        case is CancellationError: self = .left
        case let gone as URLError: self = gone.code == .cancelled ? .left : .offline
        case let DeviceAPIError.server(_, code, reason): self = Self.named(code, refusal: reason)
        default: self = .notDrawn
        }
    }

    public var maySucceedAgain: Bool { [.offline, .busy, .notDrawn].contains(self) }

    private static func named(_ code: String?, refusal: String?) -> LookProblem {
        switch code {
        case "LOOK_MAKER_UNAVAILABLE": .unavailable
        case "LOOK_BEING_DRAWN": .busy
        case "LOOK_MONTH_USED_UP": .monthUsedUp
        case "LOOK_NOT_ALLOWED": .notAllowed(refusal.flatMap(LookRefusal.init))
        case "LOOK_PHOTO_UNREADABLE": .unreadable
        default: .notDrawn
        }
    }
}
