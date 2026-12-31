import Foundation

public enum PasswordOutcome: String, Codable, Sendable, Equatable {
    case filled
    case filledAndSaved = "filled_and_saved"
    case saved
    case opened
    case openedAndSaved = "opened_and_saved"
    case openedWithSaved = "opened_with_saved"

    public var isInVault: Bool {
        switch self {
        case .filledAndSaved, .saved, .openedAndSaved: true
        case .filled, .opened, .openedWithSaved: false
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
        return try await opening(path: "passwords/open", Body(approvalRequestId: approvalRequestId, password: typed))
    }

    public func askSavedPasswords(for approvalRequestId: String) async throws -> String? {
        struct Body: Encodable { let approvalRequestId: String }
        struct Reply: Decodable { let requestId: String }
        do {
            let data = try await http.send(DeviceRequest(method: "POST", path: "passwords/saved", body: try JSONEncoder().encode(Body(approvalRequestId: approvalRequestId))))
            return try decode(Reply.self, data).requestId
        } catch let DeviceAPIError.server(status, _, _) where status == 409 {
            return nil
        }
    }

    public func openWithSavedPasswords(approvalRequestId: String, requestId: String) async throws -> PasswordOpening {
        struct Body: Encodable {
            let approvalRequestId: String
            let requestId: String
        }
        return try await opening(path: "passwords/saved/open", Body(approvalRequestId: approvalRequestId, requestId: requestId))
    }

    private func opening(path: String, _ body: some Encodable) async throws -> PasswordOpening {
        do {
            _ = try await http.send(DeviceRequest(method: "POST", path: path, body: try JSONEncoder().encode(body), idleTimeout: Self.openingTimeout))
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
