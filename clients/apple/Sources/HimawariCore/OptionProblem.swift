import Foundation

public enum OptionProblem: Error, Equatable, Sendable {
    case turnedDown
    case unreachable
    case outdated
    case failed

    public init(_ error: Error) {
        if Self.ownerTurnedItDown(error as NSError) {
            self = .turnedDown
        } else if error is URLError {
            self = .unreachable
        } else {
            self = .failed
        }
    }

    private static func ownerTurnedItDown(_ error: NSError) -> Bool {
        switch (error.domain, error.code) {
        case ("com.apple.LocalAuthentication", -2), ("com.apple.LocalAuthentication", -4), ("com.apple.LocalAuthentication", -9), ("CryptoTokenKit", -4):
            return true
        default:
            guard let cause = error.userInfo[NSUnderlyingErrorKey] as? NSError else { return false }
            return ownerTurnedItDown(cause)
        }
    }
}
