import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor BackgroundStopServer: DeviceTransport {
    private(set) var sent: [(path: String, body: [String: JSONValue])] = []

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        await record(path, body)
        if path == ManageGateway.textPath {
            return DeviceResponse(status: 200, body: Data(#"{"payloadRef":"ref-stop"}"#.utf8))
        }
        return DeviceResponse(status: 200, body: Data("{}".utf8))
    }

    private func record(_ path: String, _ body: [String: JSONValue]) {
        sent.append((path, body))
    }
}

final class BackgroundWorkStopperTests: XCTestCase {
    func testStoppingOneSubthreadSendsItsIdWithoutAMatter() async throws {
        let server = BackgroundStopServer()
        let stopper = BackgroundWorkStopper(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        try await stopper.stop(threadId: "thread-sub-1", matter: nil)
        let sent = await server.sent
        XCTAssertEqual(sent.first?.path, ManageGateway.textPath)
        XCTAssertEqual(sent.last?.body["type"], .string("thread.background.stop"))
        XCTAssertEqual(sent.last?.body["payload"], .object([
            "threadId": .string("thread-sub-1"),
            "matter": .null,
            "resultRef": .string("ref-stop"),
        ]))
    }

    func testStoppingATaskSendsTheMainConversationAndTheTask() async throws {
        let server = BackgroundStopServer()
        let stopper = BackgroundWorkStopper(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        try await stopper.stop(threadId: "thread-main", matter: "找牙医")
        let payload = await server.sent.last?.body["payload"]
        XCTAssertEqual(payload, .object([
            "threadId": .string("thread-main"),
            "matter": .string("找牙医"),
            "resultRef": .string("ref-stop"),
        ]))
    }
}
