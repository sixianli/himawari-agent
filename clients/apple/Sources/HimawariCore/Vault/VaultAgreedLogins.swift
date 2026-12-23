import Foundation

public struct VaultAgreedLogins: Sendable, Equatable {
    public static let window: TimeInterval = 3 * 60

    private struct Agreed: Sendable, Equatable {
        let login: PendingApproval.NewLogin
        let until: Date
    }

    private var agreed: [Agreed] = []
    public private(set) var added = 0

    public init() {}

    public mutating func add(_ approval: PendingApproval, now: Date) {
        guard let login = approval.display?.card?.newLogin else { return }
        agreed.removeAll { $0.login == login || $0.until <= now }
        agreed.append(Agreed(login: login, until: now.addingTimeInterval(Self.window)))
        added += 1
    }

    public func waits(now: Date) -> Bool {
        agreed.contains { $0.until > now }
    }

    public mutating func take(_ pending: [VaultPendingRequest], now: Date) -> VaultPendingRequest? {
        agreed.removeAll { $0.until <= now }
        for request in pending {
            guard let login = request.newLogin, let host = URL(string: request.origin)?.host() else { continue }
            guard let index = agreed.firstIndex(where: { $0.login.name == host && $0.login.name == login.name && $0.login.username == login.username }) else { continue }
            agreed.remove(at: index)
            return request
        }
        return nil
    }
}
