import Foundation
import Testing

@testable import HimawariCore

@Suite struct AccountDeletionTests {
    private static let origin = URL(string: "https://himawari.example.test")!
    private static let eraseAt = "2026-12-29T06:40:00.000Z"
    private static let signedIn = Timestamp.parse("2026-12-20T00:00:00.000Z")

    private static func http(_ exchange: RecordingExchange) throws -> DeviceHTTPClient {
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: origin, deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return http
    }

    private static func info(_ account: String) -> String {
        #"{"rpId":"himawari.example.test","setupCode":{"length":8,"groupSize":4,"alphabet":"ABC"}\#(account)}"#
    }

    private static func signInInfo(_ account: String) async throws -> SignInInfo {
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(info(account).utf8))])
        return try await DeviceAPI(http: DeviceHTTPClient(exchange: exchange)).signInInfo(origin: origin)
    }

    @Test func closingTheAccountSignsTheRequestWithTheConfirmKeyAndTheServersChallenge() async throws {
        let challenge = String(repeating: "A", count: 64)
        let exchange = RecordingExchange([
            HTTPExchangeResponse(status: 201, body: Data(#"{"challenge":"\#(challenge)","expiresAt":"2026-12-22T06:45:00.000Z"}"#.utf8)),
            HTTPExchangeResponse(status: 200, body: Data(#"{"eraseAt":"\#(Self.eraseAt)"}"#.utf8)),
        ])
        let closer = SignedAccountCloser(http: try Self.http(exchange), confirmKey: try SoftwareKeySigner())
        #expect(try await closer.close(reason: "r") == Self.eraseAt)
        #expect(exchange.requests.map { $0.url?.path } == ["/api/device/v1/approvals/challenge", "/api/device/v1/account/close"])
        let input = try #require(exchange.requests[1].value(forHTTPHeaderField: "Signature-Input"))
        #expect(input.components(separatedBy: challenge).count - 1 == 2)
        #expect(exchange.requests[1].httpBody == Data("{}".utf8))
    }

    @Test(arguments: [(#","lockedBackupsGoneAt":"2027-01-28T06:40:00.000Z""#, "2027-01-28T06:40:00.000Z"), (#","lockedBackupsGoneAt":null"#, nil), ("", nil)] as [(String, String?)])
    func readingWhenEverythingIsGoneChangesNothing(answer: String, goneAt: String?) async throws {
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(#"{"eraseAt":"\#(Self.eraseAt)"\#(answer)}"#.utf8))])
        let closer = SignedAccountCloser(http: try Self.http(exchange), confirmKey: try SoftwareKeySigner())
        #expect(try await closer.plan() == AccountErasePlan(eraseAt: Self.eraseAt, lockedBackupsGoneAt: goneAt))
        #expect(exchange.requests.map(\.httpMethod) == ["GET"])
        #expect(exchange.requests.map { $0.url?.path } == ["/api/device/v1/account"])
    }

    @Test func aRefusedCloseIsAnError() async throws {
        let exchange = RecordingExchange([
            HTTPExchangeResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-22T06:45:00.000Z"}"#.utf8)),
            HTTPExchangeResponse(status: 403, body: Data(#"{"error":{"code":"DEVICE_CONFIRMATION_REQUIRED"}}"#.utf8)),
        ])
        let closer = SignedAccountCloser(http: try Self.http(exchange), confirmKey: try SoftwareKeySigner())
        await #expect(throws: DeviceAPIError.self) { _ = try await closer.close(reason: "r") }
    }

    @Test func theSignInPageLearnsWhetherTheAccountIsClosing() async throws {
        let closing = try await Self.signInInfo(#","account":{"closing":{"eraseAt":"\#(Self.eraseAt)","erasing":false},"erasedAt":null}"#)
        #expect(closing.account?.closing == AccountState.Closing(eraseAt: Self.eraseAt, erasing: false))
        #expect(closing.account?.closing?.eraseDate == Timestamp.parse(Self.eraseAt))
        let open = try await Self.signInInfo(#","account":{"closing":null,"erasedAt":null}"#)
        #expect(open.account?.closing == nil)
        #expect(open.account?.lockedBackupsGoneDate == nil)
        let erased = try await Self.signInInfo(#","account":{"closing":null,"erasedAt":"\#(Self.eraseAt)","lockedBackupsGoneAt":"2027-01-28T06:40:00.000Z"}"#)
        #expect(erased.account?.lockedBackupsGoneDate == Timestamp.parse("2027-01-28T06:40:00.000Z"))
        #expect(try await Self.signInInfo("").account == nil)
    }

    @Test func leftoversAreOnlyClearedWhenThisDeviceSignedInBeforeTheErasure() {
        let erased = AccountState(closing: nil, erasedAt: Self.eraseAt)
        #expect(erased.erased(afterSignInAt: Self.signedIn) == Timestamp.parse(Self.eraseAt))
        #expect(erased.erased(afterSignInAt: Timestamp.parse("2026-12-30T00:00:00.000Z")) == nil)
        #expect(erased.erased(afterSignInAt: nil) == nil)
        #expect(AccountState(closing: nil, erasedAt: nil).erased(afterSignInAt: Self.signedIn) == nil)
        let closedAgain = AccountState(closing: AccountState.Closing(eraseAt: "2027-01-20T00:00:00.000Z", erasing: false), erasedAt: Self.eraseAt)
        #expect(closedAgain.erased(afterSignInAt: Self.signedIn) == nil)
    }

    @Test func aClosedAccountSignsTheDeviceOutLikeARemovedOneAndIsToldApart() {
        let closed = DeviceAPIError.server(status: 410, code: "DEVICE_ACCOUNT_CLOSED")
        let revoked = DeviceAPIError.server(status: 403, code: "DEVICE_REVOKED")
        #expect(closed.isRevoked && closed.isAccountClosed)
        #expect(revoked.isRevoked && !revoked.isAccountClosed)
        #expect(!DeviceAPIError.server(status: 503, code: nil).isRevoked)
        #expect(OutboxSendResult.rejected(messageId: "m", code: "DEVICE_ACCOUNT_CLOSED").deviceRevoked)
        #expect(!OutboxSendResult.rejected(messageId: "m", code: "THREAD_NOT_FOUND").deviceRevoked)
    }
}
