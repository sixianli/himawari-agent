import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor OwedServer: DeviceTransport {
    private(set) var sent: [(path: String, body: [String: JSONValue])] = []
    private let status: Int

    init(status: Int = 200) {
        self.status = status
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        await record(path, body)
        if body["type"] == .string("owed.read") {
            return DeviceResponse(status: status, body: Data(Self.snapshot.utf8))
        }
        return DeviceResponse(status: 200, body: Data("{}".utf8))
    }

    private func record(_ path: String, _ body: [String: JSONValue]) {
        sent.append((path, body))
    }

    static let snapshot = #"{"payload":{"items":[{"itemId":"owed-1","status":"asked","what":"订位","missing":"打电话","progress":"查好了","note":null,"requests":[{"messageId":"m1","threadId":"t1","saidAt":"2026-12-22T00:00:00.000Z","text":"帮我订位","tapped":false}],"question":{"threadId":"t1","messageId":"m9","optionId":"call","options":{"setId":"s1","items":[{"optionId":"call","label":"打电话订位","state":"open"}]}},"createdAt":"2026-12-22T00:00:00.000Z","updatedAt":"2026-12-22T02:00:00.000Z"}],"more":false,"generatedAt":"2026-12-22T02:00:00.000Z"}}"#
}

@MainActor
final class OwedStoreTests: XCTestCase {
    private func store(_ server: OwedServer) -> OwedStore {
        OwedStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
    }

    func testAcceptingAnswersTheOriginalQuestionInItsChat() async throws {
        let server = OwedServer()
        let store = store(server)
        await store.load()
        await store.accept(try XCTUnwrap(store.item("owed-1")))
        let command = await server.sent.first { $0.body["type"] == .string("thread.option.choose") }
        XCTAssertEqual(command?.body["payload"], .object([
            "threadId": .string("t1"),
            "messageId": .string("m9"),
            "setId": .string("s1"),
            "optionId": .string("call"),
        ]))
        XCTAssertFalse(store.failedChange)
    }

    func testDroppingAndPuttingBackNameTheItemAndTheDirection() async throws {
        let server = OwedServer()
        let store = store(server)
        await store.load()
        let item = try XCTUnwrap(store.item("owed-1"))
        await store.change(item, .drop)
        await store.change(item, .restore)
        let payloads = await server.sent.filter { $0.body["type"] == .string("owed.change") }.map { $0.body["payload"] }
        XCTAssertEqual(payloads, [
            .object(["itemId": .string("owed-1"), "action": .string("drop")]),
            .object(["itemId": .string("owed-1"), "action": .string("restore")]),
        ])
    }

    func testDroppingAWaitTellsTheServerWhichOneAndTakesItOffThePage() async throws {
        let server = OwedServer()
        let store = store(server)
        await store.load()
        await store.stopWaiting(ToolWait(itemId: "r-0123456789", what: "今天的新闻", tool: "联网搜索", until: Date()))
        let payload = await server.sent.first { $0.body["type"] == .string("owed.change") }?.body["payload"]
        XCTAssertEqual(payload, .object(["itemId": .string("r-0123456789"), "action": .string("drop")]))
        XCTAssertFalse(store.failedChange)

        let page = OwedStore.demoWaiting()
        let owed = page.items
        await page.stopWaiting(try XCTUnwrap(page.waits.first))
        XCTAssertTrue(page.waits.isEmpty)
        XCTAssertEqual(page.items, owed)
    }

    func testTheEntryShowsForAWaitAloneAndNotWhenThereIsNothing() {
        let wait = ToolWait(itemId: "r-0123456789", what: "今天的新闻", tool: "联网搜索", until: Date())
        XCTAssertTrue(OwedStore(items: [], waits: [wait]).everOwed)
        XCTAssertFalse(OwedStore(items: []).everOwed)
    }

    func testAServerWithoutOwedThingsHidesTheEntry() async {
        let store = store(OwedServer(status: 501))
        await store.load()
        XCTAssertEqual(store.phase, .unsupported)
        XCTAssertFalse(store.everOwed)
    }

    func testAChangeTheServerRefusesIsReportedAndLeavesTheItem() async throws {
        let thing = OwedStore.demoItems(ready: false)[0]
        let store = OwedStore(items: [thing], failing: true)
        await store.change(thing, .drop)
        XCTAssertTrue(store.failedChange)
        XCTAssertEqual(store.item(thing.itemId)?.status, .owed)
    }
}
