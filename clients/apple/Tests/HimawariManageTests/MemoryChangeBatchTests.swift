import Foundation
import XCTest
@testable import HimawariManage

private actor BatchServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private var undone = false
    private let withBatches: Bool

    init(withBatches: Bool = true) {
        self.withBatches = withBatches
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-06T00:00:30.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        return await respond(body)
    }

    private func respond(_ body: [String: JSONValue]) -> DeviceResponse {
        sent.append(body)
        switch body["type"] {
        case .string("memory.overview.read"):
            return DeviceResponse(status: 200, body: Data(overview().utf8))
        case .string("memory.rules.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"rules":[]}}"#.utf8))
        case .string("memory.batch.undo"):
            undone = true
            return DeviceResponse(status: 200, body: Data("{}".utf8))
        default:
            return DeviceResponse(status: 200, body: Data("{}".utf8))
        }
    }

    private func overview() -> String {
        let memories = #""memories":[],"imports":[],"capturePaused":false"#
        guard withBatches else { return #"{"payload":{\#(memories)}}"# }
        let flag = undone ? "true" : "false"
        let batches = #"""
        "changeBatches":[
          {"batchId":"dream:old","kind":"dream","finishedAt":"2026-12-04T18:00:00.000Z","undone":true,"items":[
            {"memoryId":"m9","action":"trashed","text":"主人爱喝咖啡","beforeText":null,"undone":true}]},
          {"batchId":"dream:1","kind":"dream","finishedAt":"2026-12-05T18:00:00.000Z","undone":false,"items":[
            {"memoryId":"m3","action":"created","text":"主人养了一只猫","beforeText":null,"undone":false},
            {"memoryId":"m4","action":"trashed","text":"主人平时爱喝咖啡","beforeText":null,"undone":false}]},
          {"batchId":"cascade:7","kind":"cascade","finishedAt":"2026-12-06T01:00:00.000Z","undone":\#(flag),"items":[
            {"memoryId":"m1","action":"updated","text":"跑步路线要在东京重新找","beforeText":"跑步路线在大阪城公园","undone":\#(flag)},
            {"memoryId":"m2","action":"updated","text":"周末避开东京路线","beforeText":"周末避开大阪城公园","undone":false},
            {"memoryId":"m5","action":"unsure","text":null,"beforeText":null,"undone":false}]}
        ]
        """#
        return #"{"payload":{\#(memories),\#(batches)}}"#
    }
}

@MainActor
final class MemoryChangeBatchTests: XCTestCase {
    private func loaded(_ server: BatchServer) async -> MemoryStore {
        let store = MemoryStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        await store.load()
        return store
    }

    func testRecentTidyUpsListBatchesNotUndoneNewestFirst() async {
        let store = await loaded(BatchServer())
        XCTAssertEqual(store.recentBatches.map(\.batchId), ["cascade:7", "dream:1"])
    }

    func testABatchSplitsWhatItChangedFromWhatItWasUnsureAbout() async throws {
        let store = await loaded(BatchServer())
        let cascade = try XCTUnwrap(store.changeBatch("cascade:7"))
        XCTAssertEqual(cascade.writes.map(\.memoryId), ["m1", "m2"])
        XCTAssertEqual(cascade.unsure.map(\.memoryId), ["m5"])
        XCTAssertTrue(M.batchRow(cascade).contains("2"))
        let dream = try XCTUnwrap(store.changeBatch("dream:1"))
        XCTAssertEqual(dream.trashedCount, 1)
        XCTAssertTrue(M.batchRow(dream).contains("1"))
    }

    func testUndoingABatchSendsItsIdAndReportsWhatChangedLater() async throws {
        let server = BatchServer()
        let store = await loaded(server)
        let cascade = try XCTUnwrap(store.changeBatch("cascade:7"))
        let kept = try await store.undoBatch(cascade, reason: "r")
        let sent = await server.sent
        let command = try XCTUnwrap(sent.first { $0["type"] == .string("memory.batch.undo") })
        XCTAssertEqual(command["payload"], .object(["batchId": .string("cascade:7")]))
        XCTAssertEqual(kept, 1)
        XCTAssertEqual(store.recentBatches.map(\.batchId), ["dream:1"])
    }

    func testNoTidyUpsWhenTheServerSendsNone() async {
        let store = await loaded(BatchServer(withBatches: false))
        XCTAssertTrue(store.recentBatches.isEmpty)
    }

    func testARuleOnlyCascadeListsItsRulesAndCanBeUndone() throws {
        let json = #"""
        {"batchId":"cascade:8","kind":"cascade","finishedAt":"2026-12-06T02:00:00.000Z","undone":false,"items":[],
         "rules":[
           {"ruleId":"owner:school","action":"updated","summary":"东京小学的来信要提醒我","beforeSummary":"大阪小学的来信要提醒我","undone":false},
           {"ruleId":"owner:parcel","action":"unsure","summary":"快递的来信要提醒我","beforeSummary":null,"undone":false}]}
        """#
        let batch = try JSONDecoder().decode(MemoryChangeBatch.self, from: Data(json.utf8))
        XCTAssertEqual(batch.ruleWrites.map(\.ruleId), ["owner:school"])
        XCTAssertEqual(batch.rulesUnsure.map(\.ruleId), ["owner:parcel"])
        XCTAssertTrue(batch.canUndo)
        XCTAssertTrue(M.batchRow(batch).contains("1"))
        XCTAssertEqual(batch.keptAfterUndo, 0)
    }

    func testABatchWithoutRulesStillDecodesAndOnlyUnsureRulesCannotBeUndone() throws {
        let json = #"""
        {"batchId":"cascade:9","kind":"cascade","finishedAt":"2026-12-06T02:00:00.000Z","undone":true,"items":[],
         "rules":[{"ruleId":"owner:parcel","action":"unsure","summary":"快递的来信要提醒我","beforeSummary":null,"undone":false}]}
        """#
        let batch = try JSONDecoder().decode(MemoryChangeBatch.self, from: Data(json.utf8))
        XCTAssertFalse(batch.canUndo)
        XCTAssertEqual(batch.keptAfterUndo, 0)
        let store = try JSONDecoder().decode(
            MemoryChangeBatch.self,
            from: Data(#"{"batchId":"dream:2","kind":"dream","finishedAt":"2026-12-06T02:00:00.000Z","undone":false,"items":[]}"#.utf8)
        )
        XCTAssertNil(store.rules)
        XCTAssertFalse(store.canUndo)
    }
}

final class MemoryBatchPageRowsTests: XCTestCase {
    func testOneReplysBatchesListEachMemoryOnceAndSayWhichChangeStartedIt() throws {
        let json = #"""
        [
          {"batchId":"cascade:17","kind":"cascade","finishedAt":"2026-12-14T03:28:00Z","undone":false,"because":{"text":"12 月搬到东京","trashed":false},"items":[
            {"memoryId":"m2","action":"unsure","text":"每周五在大阪城公园跑步","beforeText":null,"undone":false}]},
          {"batchId":"cascade:18","kind":"cascade","finishedAt":"2026-12-14T03:28:01Z","undone":false,"because":{"text":"不再去大阪城公园","trashed":true},"items":[
            {"memoryId":"m2","action":"unsure","text":"每周五在大阪城公园跑步","beforeText":null,"undone":false},
            {"memoryId":"m3","action":"unsure","text":"周末带女儿去公园","beforeText":null,"undone":false}]}
        ]
        """#
        let batches = try JSONDecoder().decode([MemoryChangeBatch].self, from: Data(json.utf8))
        let rows = MemoryBatchPage.rows(batches, \.unsure)
        XCTAssertEqual(rows.map(\.item.memoryId), ["m2", "m3"], "a memory flagged by two batches of one reply shows twice")
        XCTAssertEqual(rows.first?.because, M.batchBecause(MemoryChangeBatch.Because(text: "12 月搬到东京", trashed: false)))
        XCTAssertNotEqual(rows.last?.because, rows.first?.because, "each memory does not say which change made it unsure")
        XCTAssertTrue(MemoryBatchPage.rows(batches, \.writes).isEmpty, "unsure memories are listed as changed")
    }
}
