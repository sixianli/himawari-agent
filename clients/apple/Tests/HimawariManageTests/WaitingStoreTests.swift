import HimawariCore
import XCTest
@testable import HimawariManage

private actor WaitingServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private(set) var confirmed: [String] = []
    private var status = 200
    private var readStatus = 200

    func answerCommands(with status: Int) { self.status = status }

    func stopReading() { readStatus = 503 }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        await answer(path, try JSONDecoder().decode([String: JSONValue].self, from: json), confirmed: confirm != nil)
    }

    private func answer(_ path: String, _ body: [String: JSONValue], confirmed asked: Bool) -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 200, body: Data(#"{"challenge":"nonce-1"}"#.utf8))
        }
        sent.append(body)
        guard case .string(let type)? = body["type"] else { return DeviceResponse(status: 400, body: Data("{}".utf8)) }
        if asked { confirmed.append(type) }
        let payload = switch type {
        case "waiting.read":
            #"{"count":3,"agents":[{"connectionId":"c1","name":"Claude Code","total":3,"through":9,"previews":["甲","乙"],"receivedAt":"2026-12-22T01:00:00.000Z"}],"projects":[{"connectionId":"c1","connectionName":"Claude Code","projectId":"p1","projectName":null,"notes":2,"createdAt":"2026-12-22T01:00:00.000Z"}]}"#
        case "waiting.agent.read":
            body["payload"].map(Self.after) == 0
                ? #"{"connectionId":"c1","name":"Claude Code","total":3,"through":9,"items":[{"proposalId":"a","text":"甲","receivedAt":"2026-12-22T01:00:00.000Z"},{"proposalId":"b","text":"乙","receivedAt":"2026-12-22T01:00:00.000Z"}],"next":5}"#
                : #"{"connectionId":"c1","name":"Claude Code","total":3,"through":9,"items":[{"proposalId":"c","text":"丙","receivedAt":"2026-12-22T01:00:00.000Z"}],"next":null}"#
        case "waiting.handled.read":
            #"{"batches":[{"batchId":"b1","connectionId":"c1","name":"Claude Code","saved":2,"declined":1,"decidedAt":"2026-12-22T02:00:00.000Z"}],"projects":[{"connectionId":"c1","connectionName":"Claude Code","projectId":"p2","projectName":"旧博客","approval":"approved","decidedAt":"2026-12-22T03:00:00.000Z"}]}"#
        default:
            "{}"
        }
        let reads = type.hasSuffix(".read")
        return DeviceResponse(status: reads ? readStatus : status, body: Data(#"{"payload":\#(payload)}"#.utf8))
    }

    private static func after(_ payload: JSONValue) -> Double {
        if case .object(let fields) = payload, case .number(let after)? = fields["after"] { after } else { -1 }
    }
}

@MainActor
final class WaitingStoreTests: XCTestCase {
    private func store(_ server: WaitingServer) -> WaitingStore {
        WaitingStore(gateway: ManageGateway(transport: server))
    }

    private func payload(_ server: WaitingServer, of type: String) async -> JSONValue? {
        await server.sent.first { $0["type"] == .string(type) }?["payload"]
    }

    func testTheNumberIsTheOneTheServerCounted() async {
        let waiting = store(WaitingServer())
        XCTAssertNil(waiting.count)
        await waiting.load()
        XCTAssertEqual(waiting.count, 3)
        XCTAssertEqual(waiting.agents.map(\.previews), [["甲", "乙"]])
        XCTAssertNil(waiting.projects.first?.projectName)
    }

    func testEveryPageOfAnAgentsBatchIsListed() async throws {
        let waiting = store(WaitingServer())
        await waiting.load()
        let items = try await waiting.items(from: waiting.agents[0])
        XCTAssertEqual(items.map(\.text), ["甲", "乙", "丙"])
    }

    func testSavingPartOfABatchNamesWhatWasLeftOutAndAsksForFaceID() async {
        let server = WaitingServer()
        let waiting = store(server)
        await waiting.load()
        let done = await waiting.answer(waiting.agents[0], keep: true, except: ["b"])
        XCTAssertTrue(done)
        let sent = await payload(server, of: "memory.external.respond")
        XCTAssertEqual(sent, .object([
            "connectionId": .string("c1"), "through": .number(9), "total": .number(3), "keep": .bool(true), "except": .array([.string("b")]),
        ]))
        let confirmed = await server.confirmed
        XCTAssertEqual(confirmed, ["memory.external.respond"])
        XCTAssertTrue(waiting.notices.isEmpty)
    }

    func testDecliningABatchOrAProjectNeedsNoFaceID() async {
        let server = WaitingServer()
        let waiting = store(server)
        await waiting.load()
        await waiting.answer(waiting.agents[0], keep: false)
        await waiting.answer(waiting.projects[0], approve: false)
        let confirmed = await server.confirmed
        XCTAssertEqual(confirmed, [])
        let sent = await payload(server, of: "memory.mcpSync.projectDecide")
        XCTAssertEqual(sent, .object(["connectionId": .string("c1"), "projectId": .string("p1"), "approve": .bool(false)]))
    }

    func testUndoingFromHandledAsksAgain() async throws {
        let server = WaitingServer()
        let waiting = store(server)
        await waiting.loadHandled()
        let batch = try XCTUnwrap(waiting.handled?.batches.first)
        await waiting.reopen(batch)
        let sent = await payload(server, of: "memory.external.undo")
        XCTAssertEqual(sent, .object(["batchId": .string("b1"), "askAgain": .bool(true)]))
    }

    func testABatchThatChangedMeanwhileIsReadAgainAndSaysSo() async {
        let server = WaitingServer()
        await server.answerCommands(with: 409)
        let waiting = store(server)
        await waiting.load()
        let done = await waiting.answer(waiting.agents[0], keep: true)
        XCTAssertFalse(done)
        XCTAssertEqual(waiting.notices["c1"], DeviceActionsText.changed)
        XCTAssertEqual(waiting.agents.count, 1)
        await waiting.reading?.value
        let reads = await server.sent.filter { $0["type"] == .string("waiting.read") }.count
        XCTAssertEqual(reads, 2)
        XCTAssertTrue(waiting.busy.isEmpty)
    }

    func testAnAnsweredCardLeavesAtOnceWithoutWaitingForTheListsToBeReadAgain() async {
        let server = WaitingServer()
        let waiting = store(server)
        await waiting.load()
        await server.stopReading()
        let done = await waiting.answer(waiting.agents[0], keep: true)
        XCTAssertTrue(done)
        XCTAssertTrue(waiting.busy.isEmpty)
        XCTAssertEqual(waiting.agents, [])
        XCTAssertEqual(waiting.projects.count, 1, "answering one card took another one away")
        XCTAssertEqual(waiting.count, 2)
        await waiting.reading?.value
        XCTAssertEqual(waiting.count, 2)
    }

    func testAnAnswerThatWasNotSentStaysOnItsOwnCard() async {
        let server = WaitingServer()
        await server.answerCommands(with: 500)
        let waiting = store(server)
        await waiting.load()
        let done = await waiting.answer(waiting.projects[0], approve: true)
        XCTAssertFalse(done)
        XCTAssertEqual(waiting.notices, ["c1:p1": DeviceActionsText.notSent])
        XCTAssertEqual(waiting.count, 3)
        XCTAssertEqual(waiting.noticesWithoutCard, [])
    }

    func testHandledListsEverythingNewestFirst() async {
        let waiting = store(WaitingServer())
        await waiting.loadHandled()
        let entries = HandledEntry.merged(approvals: [], handled: waiting.handled)
        XCTAssertEqual(entries.map(\.id), ["project:c1:p2", "batch:b1"])
        XCTAssertEqual(HandledEntry.merged(approvals: [], handled: nil), [])
    }
}
