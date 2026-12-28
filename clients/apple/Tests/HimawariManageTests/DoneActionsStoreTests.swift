import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor ActionLog: DeviceTransport {
    private var total: Int
    private(set) var reads = 0
    private(set) var asked: [JSONValue?] = []
    private var refusesReads = false
    private let pageSize = 20

    init(total: Int) {
        self.total = total
    }

    func refuseReads() { refusesReads = true }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-11-12T00:00:30.000Z"}"#.utf8))
        }
        return await answer(try JSONDecoder().decode([String: JSONValue].self, from: json))
    }

    private func answer(_ body: [String: JSONValue]) -> DeviceResponse {
        guard body["type"] == .string("actions.read") else {
            total += 1
            return DeviceResponse(status: 200, body: Data("{}".utf8))
        }
        if refusesReads { return DeviceResponse(status: 503, body: Data(#"{"error":{"code":"BUSY"}}"#.utf8)) }
        reads += 1
        if case let .object(payload)? = body["payload"] { asked.append(payload["only"]) }
        var newest = total
        if case let .object(payload)? = body["payload"], case let .object(before)? = payload["before"], case let .string(id)? = before["entryId"] {
            newest = Int(id.dropFirst())! - 1
        }
        let oldest = max(1, newest - pageSize + 1)
        let entries = newest < 1 ? "" : (oldest...newest).reversed().map(Self.entry).joined(separator: ",")
        return DeviceResponse(status: 200, body: Data(#"{"payload":{"generatedAt":"2026-12-12T08:00:00.000Z","more":\#(oldest > 1),"holdSeconds":10,"holdChoices":[0,10],"entries":[\#(entries)]}}"#.utf8))
    }

    private static func entry(_ number: Int) -> String {
        let at = "2026-12-12T\(String(format: "%02d:%02d", number / 60, number % 60)):00.000Z"
        return #"{"entryId":"e\#(number)","threadId":"t","threadTitle":null,"tool":"memory_delete","detail":{"zh":"作废","en":"Forget","ja":"無効化"},"title":null,"preview":null,"state":"done","undo":"available","basis":null,"errorCode":null,"createdAt":"\#(at)","settledAt":null,"holdUntil":null,"undoneAt":null}"#
    }
}

@MainActor
final class DoneActionsStoreTests: XCTestCase {
    private func store(_ log: ActionLog) -> DoneActionsStore {
        DoneActionsStore(gateway: ManageGateway(transport: log, makeIdentifier: { "0123456789abcdef0123" }))
    }

    func testThePaymentsListAsksOnlyForPaymentsAndTheFullListAsksForEverything() async {
        let log = ActionLog(total: 50)
        let gateway = ManageGateway(transport: log, makeIdentifier: { "0123456789abcdef0123" })
        let payments = DoneActionsStore(gateway: gateway, only: .payments)
        await payments.load()
        await payments.loadMore()
        await DoneActionsStore(gateway: gateway).load()
        let asked = await log.asked
        XCTAssertEqual(asked, [.string("payments"), .string("payments"), nil])
    }

    func testUndoingAnOldEntryKeepsItAndEverythingAlreadyOnScreen() async throws {
        let store = store(ActionLog(total: 50))
        await store.load()
        await store.loadMore()
        await store.loadMore()
        XCTAssertEqual(store.entries.map(\.entryId), (1...50).reversed().map { "e\($0)" })
        await store.change(try XCTUnwrap(store.entry("e1")), .undo)
        XCTAssertNotNil(store.entry("e1"))
        XCTAssertEqual(store.entries.map(\.entryId), (1...51).reversed().map { "e\($0)" })
        XCTAssertFalse(store.more)
    }

    func testReadingAgainStopsAtWhatWasAlreadyShown() async {
        let log = ActionLog(total: 50)
        let store = store(log)
        await store.load()
        await store.load()
        XCTAssertEqual(store.entries.count, 20)
        XCTAssertTrue(store.more)
        let reads = await log.reads
        XCTAssertEqual(reads, 2)
    }

    func testAFailedReadKeepsTheListOnScreen() async {
        let log = ActionLog(total: 50)
        let store = store(log)
        await store.load()
        await store.loadMore()
        await log.refuseReads()
        await store.load()
        XCTAssertEqual(store.entries.count, 40)
        XCTAssertEqual(store.phase, .loaded)
    }
}
