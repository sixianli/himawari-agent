#if os(macOS) || os(Linux)
import Foundation

public enum MacConsequence: String, Sendable, Codable, Equatable {
    case none
    case spends
    case sends
    case deletes
    case unsure
}

public enum MacStepKind: Sendable, Equatable {
    case open(file: String?)
    case look
    case click(MacElement)
    case type(String, into: MacElement)
    case shortcut([String])

    public var changesTheApp: Bool {
        switch self {
        case .open, .look: false
        case .click, .type, .shortcut: true
        }
    }

    public var element: MacElement? {
        switch self {
        case let .click(element), let .type(_, element): element
        case .open, .look, .shortcut: nil
        }
    }
}

public struct MacStep: Sendable, Equatable {
    public let bundleId: String
    public let kind: MacStepKind
    public let consequence: MacConsequence

    public init(bundleId: String, kind: MacStepKind, consequence: MacConsequence) {
        self.bundleId = bundleId
        self.kind = kind
        self.consequence = consequence
    }

    public func again(in elements: [MacElement]) -> MacStep? {
        guard let element = kind.element else { return self }
        guard let found = element.again(in: elements) else { return nil }
        return switch kind {
        case .click: MacStep(bundleId: bundleId, kind: .click(found), consequence: consequence)
        case let .type(text, _): MacStep(bundleId: bundleId, kind: .type(text, into: found), consequence: consequence)
        case .open, .look, .shortcut: self
        }
    }

    func asksTheSame(as other: MacStep) -> Bool {
        guard bundleId == other.bundleId, consequence == other.consequence else { return false }
        return switch (kind, other.kind) {
        case let (.click(mine), .click(theirs)): mine.isTheSameControl(as: theirs)
        case let (.type(text, mine), .type(otherText, theirs)): text == otherText && mine.isTheSameControl(as: theirs)
        default: kind == other.kind
        }
    }
}

public enum MacStepDecision: Sendable, Equatable {
    case allowed
    case askAboutTheApp
    case askAboutTheStep
    case passwordApp
    case terminalOnlyReads
    case passwordField
    case systemSettings
    case himawariItself
    case notInstalled
}

public struct MacSoftwareGate: Sendable {
    private var forThisJob: Set<String> = []
    private var approvedSteps: [MacStep] = []
    private let himawari: String?

    public init(himawari: String? = nil) {
        self.himawari = himawari
    }

    public mutating func allowForThisJob(_ bundleId: String) {
        forThisJob.insert(bundleId)
    }

    public mutating func approveOnce(_ step: MacStep) {
        approvedSteps.append(step)
    }

    public mutating func forgetApprovals() {
        approvedSteps = []
    }

    public func neverUses(_ registration: MacAppRegistration) -> MacStepDecision? {
        if registration.bundleId == himawari { return .himawariItself }
        return switch registration.kind {
        case .passwords: .passwordApp
        case .systemSettings: .systemSettings
        case .ordinary, .terminal: nil
        }
    }

    public mutating func decide(_ step: MacStep, settings: MacAccessSettings, registration: MacAppRegistration?) -> MacStepDecision {
        guard let registration, registration.bundleId == step.bundleId else { return .notInstalled }
        if let never = neverUses(registration) { return never }
        if registration.kind == .terminal, step.kind.changesTheApp { return .terminalOnlyReads }
        if step.kind.element?.holdsPassword == true { return .passwordField }
        guard settings.allowsApp(step.bundleId) || forThisJob.contains(step.bundleId) else { return .askAboutTheApp }
        guard step.kind.changesTheApp, step.consequence != .none else { return .allowed }
        guard let approved = approvedSteps.firstIndex(where: { $0.asksTheSame(as: step) }) else { return .askAboutTheStep }
        approvedSteps.remove(at: approved)
        return .allowed
    }
}
#endif
