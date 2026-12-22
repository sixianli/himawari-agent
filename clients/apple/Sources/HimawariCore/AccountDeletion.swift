import Foundation

public struct AccountState: Codable, Sendable, Equatable {
    public struct Closing: Codable, Sendable, Equatable {
        public let eraseAt: String
        public let erasing: Bool

        public init(eraseAt: String, erasing: Bool) {
            self.eraseAt = eraseAt
            self.erasing = erasing
        }

        public var eraseDate: Date? { ServerTime.parse(eraseAt) }
    }

    public let closing: Closing?
    public let erasedAt: String?

    public init(closing: Closing?, erasedAt: String?) {
        self.closing = closing
        self.erasedAt = erasedAt
    }

    public func erased(afterSignInAt signedInAt: Date?) -> Date? {
        guard closing == nil, let signedInAt, let erased = erasedAt.flatMap(ServerTime.parse), erased > signedInAt else { return nil }
        return erased
    }
}

public protocol AccountCloser: Sendable {
    func eraseAt() async throws -> String
    func close(reason: String) async throws -> String
}

public struct SignedAccountCloser: AccountCloser {
    private struct Answer: Decodable { let eraseAt: String }
    private struct Challenge: Decodable { let challenge: String }

    static let path = "account"
    static let closePath = "account/close"
    static let challengePath = "approvals/challenge"

    private let http: DeviceHTTPClient
    private let confirmKey: DeviceKeySigner

    public init(http: DeviceHTTPClient, confirmKey: DeviceKeySigner) {
        self.http = http
        self.confirmKey = confirmKey
    }

    public func eraseAt() async throws -> String {
        try decode(Answer.self, try await http.send(DeviceRequest(method: "GET", path: Self.path))).eraseAt
    }

    public func close(reason: String) async throws -> String {
        let empty = Data("{}".utf8)
        let issued = try await http.send(DeviceRequest(method: "POST", path: Self.challengePath, body: empty))
        let closed = try await http.send(DeviceRequest(
            method: "POST",
            path: Self.closePath,
            body: empty,
            nonce: try decode(Challenge.self, issued).challenge,
            confirmSigner: confirmKey,
            confirmReason: reason
        ))
        return try decode(Answer.self, closed).eraseAt
    }

    private func decode<Value: Decodable>(_ type: Value.Type, _ data: Data) throws -> Value {
        guard let value = try? JSONDecoder().decode(type, from: data) else { throw DeviceAPIError.invalidResponse }
        return value
    }
}
