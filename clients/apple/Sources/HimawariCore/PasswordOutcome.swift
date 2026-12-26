import Foundation

public enum PasswordOutcome: String, Codable, Sendable, Equatable {
    case filled
    case filledAndSaved = "filled_and_saved"
    case saved
    case opened

    public var isInVault: Bool {
        switch self {
        case .filledAndSaved, .saved: true
        case .filled, .opened: false
        }
    }
}

public struct PasswordSaid: Sendable, Equatable {
    public let outcome: PasswordOutcome
    public let inChat: Bool

    public init(outcome: PasswordOutcome, inChat: Bool) {
        self.outcome = outcome
        self.inChat = inChat
    }
}

public enum PasswordOpening: Sendable, Equatable {
    case opened
    case refused(code: String)
}

extension DeviceAPI {
    static let openingTimeout: TimeInterval = 600

    public func open(approvalRequestId: String, with typed: String) async throws -> PasswordOpening {
        struct Body: Encodable {
            let approvalRequestId: String
            let password: String
        }
        do {
            _ = try await http.send(DeviceRequest(method: "POST", path: "passwords/open", body: try JSONEncoder().encode(Body(approvalRequestId: approvalRequestId, password: typed)), idleTimeout: Self.openingTimeout))
            return .opened
        } catch let DeviceAPIError.server(status, code, _) where status == 409 {
            return .refused(code: code ?? "failed")
        }
    }

    public func say(_ outcome: PasswordOutcome, in threadId: String) async -> PasswordSaid {
        struct Body: Encodable {
            let threadId: String
            let outcome: PasswordOutcome
        }
        struct Reply: Decodable { let said: Bool }
        let reply = try? decode(
            Reply.self,
            try await http.send(DeviceRequest(method: "POST", path: "passwords/said", body: try JSONEncoder().encode(Body(threadId: threadId, outcome: outcome))))
        )
        return PasswordSaid(outcome: outcome, inChat: reply?.said ?? false)
    }
}
