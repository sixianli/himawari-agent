import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct RoundsInTheTranscriptTests {
    private let threadId = "t"
    private let screenful = 60
    private let start = Date(timeIntervalSince1970: 1_797_000_000)
    private let look = ChatRowLook(herWidth: 300, ownerWidth: 240)

    private func store() throws -> ChatStore {
        struct NoServer: HTTPExchange {
            func send(_ request: URLRequest) async throws -> HTTPExchangeResponse { HTTPExchangeResponse(status: 503, body: Data()) }
            func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) { throw HTTPExchangeError.streamingUnsupported }
        }
        let http = DeviceHTTPClient(exchange: NoServer())
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func message(_ id: String, _ sequence: Int, _ role: MessageRole, run: String? = nil) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: role, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: run, committedAt: "2026-12-22T02:00:00Z")
    }

    private func fill(_ store: ChatStore, messages: [ThreadMessage], runs: [ThreadRunSummary]) throws {
        store.details[threadId] = try detail(messages: messages, runs: runs, removals: 0)
        for message in messages { store.texts[message.contentRef] = "说的话 \(message.messageId)" }
    }

    private func detail(messages: [ThreadMessage], runs: [ThreadRunSummary], removals: Int) throws -> ThreadDetail {
        let json = #"{"threadId":"t","revision":\#(removals + 1),"removalRevision":\#(removals),"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":1,"createdAt":"2026-12-22T00:00:00Z","updatedAt":"2026-12-22T00:00:00Z"}"#
        let thread = try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
        return ThreadDetail(thread: thread, messages: messages, runs: runs, nextSequence: nil)
    }

    private func talk(_ store: ChatStore, rounds: Int) throws {
        let messages = (0..<rounds).flatMap { round in
            [message("q\(round)", round * 2 + 1, .owner, run: "r\(round)"), message("a\(round)", round * 2 + 2, .agent, run: "r\(round)")]
        }
        try fill(store, messages: messages, runs: (0..<rounds).map { ThreadRunSummary(runId: "r\($0)", revision: 1, status: "completed") })
    }

    private func round(_ runId: String, of messageId: String?, _ line: ProcessLine, inBackground: Bool = false) -> ThreadRunSummary {
        let status = switch line {
        case .queued: "accepted"
        case .working: "running"
        case .waiting: "waiting_for_owner"
        case .failed: "failed"
        case .stopped: "cancelled"
        case .done: "completed"
        }
        return ThreadRunSummary(runId: runId, revision: 1, status: status, progress: RoundProgress(messageId: messageId, forMessageId: messageId, receivedAt: start, inBackground: inBackground, line: line))
    }

    private var working: ProcessLine { .working(ProcessLine.Doing(activity: .thinking, startedAt: start)) }

    @Test func theLineForDeletedRoundsSitsWhereTheyWereAndOnlyWhenThatPlaceIsShown() throws {
        let store = try store()
        try talk(store, rounds: 5)
        let all = store.messages(in: threadId)
        let pick = try #require(ChatRoundPick(threadId: threadId, rounds: ["r2"], messages: all))
        let deleted = DeletedRounds(pick: .rounds(pick), rounds: 1)
        let page = { (limit: Int) in store.rowPage(in: self.threadId, approvals: ApprovalCards(), limit: limit) }
        #expect(!store.rows(on: page(screenful), marking: deleted, in: threadId).map(\.id).contains("deleted"))
        try fill(store, messages: all.filter { $0.runId != "r2" }, runs: [])
        #expect(store.rows(on: page(screenful), marking: deleted, in: threadId).map(\.id) == ["message:q0", "message:a0", "message:q1", "message:a1", "deleted", "message:q3", "message:a3", "message:q4", "message:a4"])
        #expect(store.rows(on: page(2), marking: deleted, in: threadId).map(\.id) == ["message:q4", "message:a4"])
        #expect(store.rows(on: page(screenful), marking: nil, in: threadId) == page(screenful).rows)
    }

    @Test func pickingARoundMarksEveryRowOfItAndPutsOneCircleOnTheFirst() throws {
        let store = try store()
        try talk(store, rounds: 3)
        let rows = store.rowPage(in: threadId, approvals: ApprovalCards(), limit: screenful).rows
        #expect(store.rowModels(of: rows, in: threadId, look: look).allSatisfy { $0.mark == nil })
        var picking = look
        picking.picking = RoundPicking(rounds: ["r1"])
        let marks = store.rowModels(of: rows, in: threadId, look: picking).compactMap(\.mark)
        #expect(marks.map(\.picked) == [false, false, true, true, false, false])
        #expect(marks.map(\.leads) == [true, false, true, false, true, false])
    }

    @Test func theLineOfWorkUnderAQuestionIsPickedWithThatQuestionEvenAfterStartingAgain() throws {
        let store = try store()
        try fill(store, messages: [message("q1", 1, .owner, run: "r1"), message("q2", 2, .owner, run: "r2")], runs: [round("r1", of: "q1", .failed(RunFailure(reasonCode: "PI_MODEL_UNAVAILABLE", triedAgain: false))), round("r1-again", of: "q1", working), round("r2", of: "q2", working)])
        let rows = store.rowPage(in: threadId, approvals: ApprovalCards(), limit: screenful).rows
        #expect(rows.map(\.id) == ["message:q1", "job:q1", "message:q2", "job:q2"])
        let marks = RoundMark.marks(in: rows, picking: RoundPicking(rounds: ["r1"]))
        #expect(rows.map { marks[$0.id]?.round } == ["r1", "r1", "r2", "r2"])
        #expect(rows.map { marks[$0.id]?.picked } == [true, true, false, false])
        #expect(rows.map { marks[$0.id]?.leads } == [true, false, true, false])
    }

    @Test func theLineForDeletedRoundsNeverComesBetweenAQuestionAndTheWorkUnderIt() throws {
        let store = try store()
        let gone = message("q9", 9, .owner, run: "r9")
        try fill(store, messages: [message("q1", 1, .owner, run: "r1")], runs: [round("r1", of: "q1", working)])
        let pick = try #require(ChatRoundPick(threadId: threadId, rounds: ["r9"], messages: [gone]))
        let page = store.rowPage(in: threadId, approvals: ApprovalCards(), limit: screenful)
        #expect(store.rows(on: page, marking: DeletedRounds(pick: .rounds(pick), rounds: 1), in: threadId).map(\.id) == ["message:q1", "job:q1", "deleted"])
    }

    @Test func deletingARoundStillBeingAnsweredTakesItsHalfWrittenAnswerAndLeavesTheOtherRoundWriting() async throws {
        let store = try store()
        let left = message("q2", 2, .owner, run: "r2")
        try fill(store, messages: [message("q1", 1, .owner, run: "r1"), left], runs: [round("r1", of: "q1", working), round("r2", of: "q2", working)])
        for runId in ["r1", "r2"] { store.stream(StreamingReply(runId: runId), in: threadId) }
        await store.take(try detail(messages: [left], runs: [round("r2", of: "q2", working)], removals: 1), in: threadId, acceptedBefore: []) { _ in }
        #expect(store.messages(in: threadId).map(\.messageId) == ["q2"])
        #expect(store.streaming[threadId]?.map(\.runId) == ["r2"])
    }
}
