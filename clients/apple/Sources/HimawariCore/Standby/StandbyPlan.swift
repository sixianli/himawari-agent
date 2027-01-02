import Foundation

public enum StandbyTrouble: String, Codable, Sendable, Equatable, CaseIterable {
    case microphone
    case notAllowed
    case lowPower
    case hot
}

public struct StandbyPlan: Sendable, Equatable {
    public enum State: Sendable, Equatable {
        case off
        case opening
        case waiting
        case talking
        case interrupted
        case halted(StandbyTrouble)

        public var isHalted: Bool {
            if case .halted = self { true } else { false }
        }
    }

    public enum Event: Sendable, Equatable {
        case turnedOn
        case turnedOff
        case opened
        case openingFailed(mayAsk: Bool)
        case called
        case callOver
        case interruptionBegan
        case interruptionEnded
        case power(lowPower: Bool, hot: Bool)
        case cameForward
    }

    public enum Step: Sendable, Equatable {
        case open(after: TimeInterval)
        case close
        case warnLater(StandbyTrouble, after: TimeInterval)
        case warn(StandbyTrouble)
        case takeWarningBack
    }

    public static let interruptionMayLast: TimeInterval = 60
    public static let triesAgainAfter: [TimeInterval] = [1, 3, 8]

    public private(set) var state: State = .off
    private var tries = 0
    private var lowPower = false
    private var hot = false
    private var endsCallInto: StandbyTrouble?

    public init() {}

    public var isOn: Bool { state != .off }

    public var hearsName: Bool { state == .waiting }

    public mutating func take(_ event: Event) -> [Step] {
        guard state != .off || event == .turnedOn else {
            if case let .power(lowPower, hot) = event { (self.lowPower, self.hot) = (lowPower, hot) }
            return []
        }
        switch event {
        case .turnedOn:
            return open()
        case .turnedOff:
            state = .off
            endsCallInto = nil
            return [.takeWarningBack, .close]
        case .opened:
            guard state == .opening else { return [] }
            state = .waiting
            tries = 0
            return [.takeWarningBack]
        case let .openingFailed(mayAsk):
            guard state == .opening else { return [] }
            guard mayAsk else { return halt(.notAllowed) }
            guard tries < Self.triesAgainAfter.count else { return halt(.microphone) }
            tries += 1
            return [.open(after: Self.triesAgainAfter[tries - 1])]
        case .called:
            state = .talking
            return [.takeWarningBack]
        case .callOver:
            guard state == .talking else { return [] }
            if let trouble = endsCallInto {
                endsCallInto = nil
                return halt(trouble)
            }
            return open()
        case .interruptionBegan:
            guard state == .waiting || state == .opening else { return [] }
            state = .interrupted
            return [.warnLater(.microphone, after: Self.interruptionMayLast)]
        case .interruptionEnded:
            guard state == .interrupted || state == .halted(.microphone) else { return [] }
            return open()
        case let .power(lowPower, hot):
            (self.lowPower, self.hot) = (lowPower, hot)
            return followPower()
        case .cameForward:
            switch state {
            case .interrupted, .halted: return open()
            case .off, .opening, .waiting, .talking: return []
            }
        }
    }

    private var powerTrouble: StandbyTrouble? { hot ? .hot : lowPower ? .lowPower : nil }

    private mutating func followPower() -> [Step] {
        switch state {
        case .opening, .waiting, .interrupted:
            return powerTrouble.map { halt($0) } ?? []
        case .talking:
            endsCallInto = powerTrouble
            return []
        case .halted(.lowPower), .halted(.hot):
            return powerTrouble == nil ? open() : []
        case .off, .halted:
            return []
        }
    }

    private mutating func open() -> [Step] {
        tries = 0
        if let trouble = powerTrouble { return halt(trouble) }
        state = .opening
        return [.open(after: 0)]
    }

    private mutating func halt(_ trouble: StandbyTrouble) -> [Step] {
        let known = state == .halted(trouble)
        state = .halted(trouble)
        return known ? [] : [.close, .takeWarningBack, .warn(trouble)]
    }
}
