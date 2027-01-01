import Foundation

public enum PhoneHandProblem: String, Sendable, CaseIterable {
    case bluetoothOff
    case bluetoothNotAllowed
    case notFound
    case dropped
    case notPaired
    case noCommands
    case noReply
    case oldProgram
    case leftWhileConnecting
}

public struct PhoneHandTrouble: Error, Sendable, Equatable {
    private static let needsPairing: [String: Set<Int>] = [
        "CBATTErrorDomain": [5, 8, 12, 15],
        "CBErrorDomain": [14, 15],
    ]

    public let problem: PhoneHandProblem
    public let fault: String?

    public init(_ problem: PhoneHandProblem) {
        self.problem = problem
        fault = nil
    }

    public init(_ error: (any Error)?, otherwise problem: PhoneHandProblem) {
        let error = error.map { $0 as NSError }
        let pairing = error.flatMap { Self.needsPairing[$0.domain]?.contains($0.code) } ?? false
        self.problem = pairing ? .notPaired : problem
        fault = error.map { "\($0.domain) \($0.code)" }
    }
}
