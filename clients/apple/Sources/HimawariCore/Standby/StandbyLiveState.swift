import Foundation

public struct StandbyLiveState: Codable, Hashable, Sendable {
    public enum Phase: Codable, Hashable, Sendable {
        case waiting
        case call(VoiceStatus)
        case stopped(StandbyTrouble)
    }

    public var phase: Phase
    public var ears: Bool

    public init(phase: Phase, ears: Bool) {
        self.phase = phase
        self.ears = ears
    }

    public init?(_ state: StandbyPlan.State, call: VoiceStatus?, ears: Bool) {
        if let call {
            self.init(phase: .call(call), ears: ears)
            return
        }
        switch state {
        case .off: return nil
        case .opening, .waiting, .talking: self.init(phase: .waiting, ears: ears)
        case .interrupted: self.init(phase: .stopped(.microphone), ears: ears)
        case let .halted(trouble): self.init(phase: .stopped(trouble), ears: ears)
        }
    }
}
