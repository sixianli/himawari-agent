import Foundation
import XCTest
@testable import HimawariManage

private actor SourceServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private var fileUndone = false
    private var recheckUndone = false

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-22T00:00:30.000Z"}"#.utf8))
        }
        return await respond(try JSONDecoder().decode([String: JSONValue].self, from: json))
    }

    private func respond(_ body: [String: JSONValue]) -> DeviceResponse {
        sent.append(body)
        switch body["type"] {
        case .string("memory.overview.read"):
            return DeviceResponse(status: 200, body: Data(overview().utf8))
        case .string("memory.rules.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"rules":[]}}"#.utf8))
        case .string("memory.import.undo"): fileUndone = true
        case .string("memory.batch.undo"): recheckUndone = true
        default: break
        }
        return DeviceResponse(status: 200, body: Data("{}".utf8))
    }

    private func overview() -> String {
        let fromFile = fileUndone ? "trashed" : "active"
        return #"""
        {"payload":{"capturePaused":false,"memories":[
          \#(memory("said", origin: "owner", batch: "null", status: "active")),
          \#(memory("file-1", origin: "file", batch: #""memory-import-1""#, status: fromFile)),
          \#(memory("file-2", origin: "file", batch: #""memory-import-1""#, status: fromFile)),
          \#(memory("pasted", origin: "import", batch: #""memory-import-2""#, status: "active"))],
        "imports":[
          {"batchId":"memory-import-1","source":"assistant","itemCount":2,"fileName":"记忆导出.md","createdAt":"2026-12-13T03:00:00.000Z","undone":\#(fileUndone)},
          {"batchId":"memory-import-2","source":"assistant","itemCount":1,"fileName":null,"createdAt":"2026-12-07T03:00:00.000Z","undone":false}],
        "sourceRechecks":[
          {"batchId":"recheck:1","finishedAt":"2026-12-24T03:00:00.000Z","undone":\#(recheckUndone),"items":[
            {"memoryId":"said","text":"对花生过敏","origin":"owner"},{"memoryId":"gone","text":null,"origin":"mail"}]}]}}
        """#
    }

    private func memory(_ id: String, origin: String, batch: String, status: String) -> String {
        #"{"memoryId":"\#(id)","revision":1,"text":"\#(id)","inference":false,"origin":"\#(origin)","sourceThreadId":null,"sourceRefs":[],"category":"other","subCategory":null,"status":"\#(status)","recordedAt":"2026-12-13T03:00:00.000Z","lastUsedAt":null,"importBatchId":\#(batch),"history":[]}"#
    }
}

@MainActor
final class MemorySourceBatchTests: XCTestCase {
    private func loaded(_ server: SourceServer) async -> MemoryStore {
        let store = MemoryStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        await store.load()
        return store
    }

    func testAMemoryFromAFileLeadsToThatFileAndOtherMemoriesLeadNowhere() async throws {
        let store = await loaded(SourceServer())
        let fromFile = try XCTUnwrap(store.memory("file-1"))
        XCTAssertEqual(store.fileBatch(of: fromFile)?.fileName, "记忆导出.md")
        XCTAssertNil(store.fileBatch(of: try XCTUnwrap(store.memory("said"))))
        XCTAssertNil(store.fileBatch(of: try XCTUnwrap(store.memory("pasted"))))
    }

    func testUndoingAFileSendsItsBatchAndLeavesNoneOfItsMemories() async throws {
        let server = SourceServer()
        let store = await loaded(server)
        let batch = try XCTUnwrap(store.fileBatch("memory-import-1"))
        XCTAssertEqual(store.memories(in: batch).map(\.memoryId), ["file-1", "file-2"])
        try await store.undoFileBatch(batch, reason: "r")
        let sent = await server.sent
        let command = try XCTUnwrap(sent.first { $0["type"] == .string("memory.import.undo") })
        XCTAssertEqual(command["payload"], .object(["batchId": .string("memory-import-1")]))
        let undone = try XCTUnwrap(store.fileBatch("memory-import-1"))
        XCTAssertTrue(undone.undone)
        XCTAssertTrue(store.memories(in: undone).isEmpty)
        XCTAssertNotNil(store.memory("said"))
    }

    func testARecheckIsListedWithTheTidyUpsUntilItIsUndone() async throws {
        let server = SourceServer()
        let store = await loaded(server)
        let recheck = try XCTUnwrap(store.recentRechecks.first)
        let rows = MemoryTidyUpsPage.rows(batches: [], rechecks: store.recentRechecks)
        XCTAssertEqual(rows.map(\.id), ["recheck:1"])
        XCTAssertTrue(try XCTUnwrap(rows.first).text.contains("2"))
        try await store.undoRecheck(recheck, reason: "r")
        let sent = await server.sent
        let command = try XCTUnwrap(sent.first { $0["type"] == .string("memory.batch.undo") })
        XCTAssertEqual(command["payload"], .object(["batchId": .string("recheck:1")]))
        XCTAssertTrue(store.recentRechecks.isEmpty)
        XCTAssertEqual(store.recheck("recheck:1")?.undone, true)
    }
}
