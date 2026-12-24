import Foundation
import XCTest
@testable import HimawariManage

private actor ChatAppsServer: DeviceTransport {
    private(set) var paths: [String] = []
    private(set) var bodies: [String: [String: JSONValue]] = [:]
    private(set) var confirmed: Set<String> = []
    private var answers: [String: (Int, String)] = [:]

    func set(_ path: String, _ body: String, status: Int = 200) {
        answers[path] = (status, body)
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let decoded = (try? JSONDecoder().decode([String: JSONValue].self, from: json)) ?? [:]
        return await answer(path, decoded, confirmed: nonce != nil && confirm != nil)
    }

    private func answer(_ path: String, _ body: [String: JSONValue], confirmed withKey: Bool) -> DeviceResponse {
        paths.append(path)
        bodies[path] = body
        if withKey { confirmed.insert(path) }
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 200, body: Data(#"{"challenge":"nonce-1"}"#.utf8))
        }
        let (status, text) = answers[path] ?? (404, #"{"error":{"code":"DEVICE_PATH_NOT_ALLOWED"}}"#)
        return DeviceResponse(status: status, body: Data(text.utf8))
    }
}

private func line(_ status: String, _ extra: String = "") -> String {
    #"{"name":"line","title":"LINE","status":"\#(status)","setupUrl":"https://entry.line.biz/form/entry/unverified","fields":[{"name":"channelId","title":"Channel ID","secret":false},{"name":"channelSecret","title":"Channel secret","secret":true}]\#(extra)}"#
}

@MainActor
final class ChatAppsStoreTests: XCTestCase {
    private let values = ["channelId": " 2008887771\n", "channelSecret": "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"]

    private func store(_ server: ChatAppsServer) -> ChatAppsStore {
        ChatAppsStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
    }

    func testShowsOnlyTheAppsTheServerOffers() async {
        let server = ChatAppsServer()
        let chatApps = store(server)
        await chatApps.load()
        XCTAssertEqual(chatApps.apps, [])
        await server.set(ChatAppsStore.listPath, #"{"apps":[{"name":"line","title":"LINE","status":"not_connected"}]}"#)
        await chatApps.load()
        XCTAssertEqual(chatApps.apps.map(\.title), ["LINE"])
        XCTAssertFalse(chatApps.apps[0].connected)
    }

    func testConnectingSendsBothTrimmedValuesWithFaceIDAndReturnsWhereToGoNext() async throws {
        let server = ChatAppsServer()
        await server.set(ChatAppsStore.readPath, #"{"app":\#(line("not_connected"))}"#)
        await server.set(ChatAppsStore.connectPath, #"{"outcome":"started","app":\#(line("waiting_for_owner", #","openUrl":"https://line.me/R/oaMessage/%40himawari/","receiving":false"#))}"#)
        let chatApps = store(server)
        await chatApps.read("line")
        let detail = try XCTUnwrap(chatApps.details["line"])
        let outcome = await chatApps.connect(detail, values: values, reason: "连接 LINE")
        guard case .started(let started) = outcome else { return XCTFail("not started: \(outcome)") }
        XCTAssertTrue(started.waitingForOwner)
        XCTAssertTrue(started.notReceiving)
        XCTAssertEqual(started.openUrl, "https://line.me/R/oaMessage/%40himawari/")
        let bodies = await server.bodies
        XCTAssertEqual(bodies[ChatAppsStore.connectPath], [
            "app": .string("line"),
            "fields": .object(["channelId": .string("2008887771"), "channelSecret": .string("a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1")]),
        ])
        let confirmed = await server.confirmed
        XCTAssertEqual(confirmed, [ChatAppsStore.connectPath])
    }

    func testAMissingValueIsNeverSentAndARefusalIsNotShownAsConnected() async throws {
        let server = ChatAppsServer()
        await server.set(ChatAppsStore.readPath, #"{"app":\#(line("not_connected"))}"#)
        await server.set(ChatAppsStore.connectPath, #"{"outcome":"refused_credentials"}"#)
        let chatApps = store(server)
        await chatApps.read("line")
        let detail = try XCTUnwrap(chatApps.details["line"])
        let missing = await chatApps.connect(detail, values: ["channelId": "2008887771", "channelSecret": "  "], reason: "连接 LINE")
        XCTAssertEqual(missing, .failed)
        let paths = await server.paths
        XCTAssertFalse(paths.contains(ChatAppsStore.connectPath))
        let refused = await chatApps.connect(detail, values: values, reason: "连接 LINE")
        XCTAssertEqual(refused, .refusedCredentials)
        XCTAssertEqual(chatApps.details["line"]?.status, "not_connected")
    }

    func testDisconnectingReadsTheStateBackFromTheServer() async throws {
        let server = ChatAppsServer()
        await server.set(ChatAppsStore.listPath, #"{"apps":[{"name":"line","title":"LINE","status":"connected"}]}"#)
        await server.set(ChatAppsStore.readPath, #"{"app":\#(line("connected", #","messagesLeft":187"#))}"#)
        let chatApps = store(server)
        await chatApps.load()
        await chatApps.read("line")
        XCTAssertEqual(chatApps.details["line"]?.messagesLeft, 187)
        await server.set(ChatAppsStore.disconnectPath, "{}", status: 500)
        do {
            try await chatApps.disconnect("line")
            XCTFail("a failed disconnect was reported as done")
        } catch {}
        XCTAssertTrue(chatApps.apps[0].connected)
        await server.set(ChatAppsStore.disconnectPath, #"{"disconnected":true}"#)
        await server.set(ChatAppsStore.readPath, #"{"app":\#(line("not_connected"))}"#)
        try await chatApps.disconnect("line")
        XCTAssertFalse(chatApps.apps[0].connected)
        XCTAssertNil(chatApps.details["line"]?.messagesLeft)
    }

    func testAPageThatCannotBeReadSaysSoAndRecovers() async {
        let server = ChatAppsServer()
        let chatApps = store(server)
        await chatApps.read("line")
        XCTAssertEqual(chatApps.unreadable, ["line"])
        await server.set(ChatAppsStore.readPath, #"{"app":\#(line("not_connected"))}"#)
        await chatApps.read("line")
        XCTAssertEqual(chatApps.unreadable, [])
    }
}
