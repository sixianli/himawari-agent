import Foundation

public enum PasswordOutcome: String, Codable, Sendable, Equatable {
    case filled
    case filledAndSaved = "filled_and_saved"
    case saved
}

public struct PasswordSaid: Sendable, Equatable {
    public let outcome: PasswordOutcome
    public let inChat: Bool

    public init(outcome: PasswordOutcome, inChat: Bool) {
        self.outcome = outcome
        self.inChat = inChat
    }
}

extension DeviceAPI {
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
