import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct ChatRowsTests {
    private let threadId = "t"
    private let screenful = 60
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

    private func outgoing(_ id: String, text: String = "明天提醒我") -> OutgoingMessage {
        OutgoingMessage(messageId: id, threadId: threadId, expectedRevision: 1, text: text, createdAt: Date(timeIntervalSince1970: 1_797_000_000))
    }

    private func step(_ runId: String, _ sequence: Int, _ phase: ExecutionPhase) -> ExecutionRecord {
        ExecutionRecord(id: "\(runId)-\(sequence)", sequence: sequence, itemId: "\(runId)-tool", kind: .tool, phase: phase, name: "web_search", occurredAt: Date(timeIntervalSince1970: 1_797_000_000 + Double(sequence)), activity: "查新干线")
    }

    private func fill(_ store: ChatStore, messages: [ThreadMessage], runs: [ThreadRunSummary]) throws {
        let json = #"{"threadId":"t","revision":1,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":1,"createdAt":"2026-12-22T00:00:00Z","updatedAt":"2026-12-22T00:00:00Z"}"#
        let thread = try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
        store.details[threadId] = ThreadDetail(thread: thread, messages: messages, runs: runs, nextSequence: nil)
        for message in messages { store.texts[message.contentRef] = "说的话 \(message.messageId)" }
    }

    private func talk(_ store: ChatStore, rounds: Int) throws {
        var messages: [ThreadMessage] = []
        var runs: [ThreadRunSummary] = []
        for round in 0..<rounds {
            messages.append(message("q\(round)", round * 2 + 1, .owner, run: "r\(round)"))
            messages.append(message("a\(round)", round * 2 + 2, .agent, run: "r\(round)"))
            runs.append(ThreadRunSummary(runId: "r\(round)", revision: 1, status: "completed"))
            store.executions["r\(round)"] = [step("r\(round)", 1, .started), step("r\(round)", 2, .completed)]
        }
        try fill(store, messages: messages, runs: runs)
    }

    private func draw(_ store: ChatStore, limit: Int, approvalRuns: Set<String> = []) -> [ChatRowModel] {
        store.rowModels(of: store.rowPage(in: threadId, approvals: ApprovalCards(pending: approvalRuns), limit: limit).rows, in: threadId, look: look)
    }

    private func ids(_ store: ChatStore, approvalRuns: Set<String> = [], cardsShown: Bool = true, limit: Int = 60) -> [String] {
        store.rowPage(in: threadId, approvals: ApprovalCards(pending: approvalRuns, shown: cardsShown), limit: limit).rows.map(\.id)
    }

    @Test func drawingALongChatOnlyReadsTheRunsThatAreShownHoweverLongTheChatIs() throws {
        for rounds in [100, 3000] {
            let store = try store()
            try talk(store, rounds: rounds)
            #expect(draw(store, limit: screenful).count == screenful)
            #expect(store.readings.worked <= screenful, "\(rounds) rounds: read \(store.readings.worked) runs to draw \(screenful) rows")
        }
    }

    @Test func drawingAgainWithNothingNewReadsNothingAndOneNewStepReadsOneRun() throws {
        let store = try store()
        try talk(store, rounds: 500)
        _ = draw(store, limit: screenful)
        let first = store.readings.worked
        _ = draw(store, limit: screenful)
        #expect(store.readings.worked == first)
        store.executions["r499"]?.append(step("r499", 3, .updated))
        _ = draw(store, limit: screenful)
        #expect(store.readings.worked == first + 1)
    }

    @Test func onlyTheAnswerGivenByTheDefaultModelCarriesTheSubstitutionNote() throws {
        let store = try store()
        try talk(store, rounds: 3)
        let note = #"{"chosenModelRef":"claude-2/sonnet","chosenModelName":"Sonnet","modelRef":"magpie-main","modelName":"himawari-main","provider":"claude-2","reason":"quota_exceeded","httpStatus":400}"#
        store.executions["r1"]?.append(ExecutionRecord(id: "r1-3", sequence: 3, itemId: "r1-3", kind: .status, phase: .updated, name: ModelSubstitution.recordName, text: note, occurredAt: Date(timeIntervalSince1970: 1_797_000_003)))
        let noted = draw(store, limit: screenful).filter { $0.substitution != nil }
        #expect(noted.map(\.row.id) == ["message:a1"])
        #expect(noted.first?.substitution?.reason == .quotaExceeded)
    }

    @Test func aPageShowsTheNewestRowsAndSaysWhetherOlderOnesAreHidden() throws {
        let store = try store()
        try talk(store, rounds: 3)
        #expect(store.rowPage(in: threadId, approvals: ApprovalCards(), limit: 4) == ChatRowPage(rows: [.message(message("q1", 3, .owner, run: "r1")), .message(message("a1", 4, .agent, run: "r1")), .message(message("q2", 5, .owner, run: "r2")), .message(message("a2", 6, .agent, run: "r2"))], hidesOlder: true))
        #expect(!store.rowPage(in: threadId, approvals: ApprovalCards(), limit: 6).hidesOlder)
        #expect(ids(store) == ["message:q0", "message:a0", "message:q1", "message:a1", "message:q2", "message:a2"])
    }

    @Test func goingOnlineOrOfflineOnlyChangesMessagesStillWaitingToBeSent() throws {
        let store = try store()
        try talk(store, rounds: 5)
        store.queued = [OutboxItem(message: outgoing("m-9"), state: .waiting, attempts: 0, lastErrorCode: nil)]
        store.connection = .offline
        let offline = draw(store, limit: screenful)
        store.connection = .online
        let online = draw(store, limit: screenful)
        #expect(zip(offline, online).filter { $0 != $1 }.map(\.0.row.id) == ["message:m-9"])
    }

    @Test func pickingARowToSelectOrFlashChangesOnlyThatRow() throws {
        let store = try store()
        try talk(store, rounds: 5)
        let rows = store.rowPage(in: threadId, approvals: ApprovalCards(), limit: screenful).rows
        let before = store.rowModels(of: rows, in: threadId, look: look)
        var picked = look
        picked.selecting = "a2"
        picked.flashing = "q4"
        let after = store.rowModels(of: rows, in: threadId, look: picked)
        #expect(zip(before, after).filter { $0 != $1 }.map(\.0.row.id) == ["message:a2", "message:q4"])
    }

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

    @Test func aReplyQuotesAMessageThatIsTooFarBackToBeShown() throws {
        let store = try store()
        try talk(store, rounds: 200)
        store.accepted = [outgoing("m-9", text: MessageReply.compose(replyingTo: "q0", text: "还记得吗")), outgoing("m-10", text: MessageReply.compose(replyingTo: "gone", text: "这条呢"))]
        let shown = draw(store, limit: 4)
        #expect(shown.first { $0.row.id == "message:m-9" }?.quote == BubbleQuote(targetId: "q0", fromAgent: false, line: "说的话 q0"))
        #expect(shown.first { $0.row.id == "message:m-10" }?.quote == .missing())
    }

    @Test func reachingAMessageCountsExactlyTheRowsFromItToTheLatest() throws {
        let store = try store()
        try talk(store, rounds: 200)
        store.accepted = [outgoing("m-9")]
        let needed = try #require(store.rowsFromEnd(ofMessage: "q3", in: threadId, approvals: ApprovalCards()))
        #expect(ids(store, limit: needed).first == "message:q3")
        #expect(store.rowsFromEnd(ofMessage: "m-9", in: threadId, approvals: ApprovalCards()) == 2)
        #expect(store.rowsFromEnd(ofMessage: "gone", in: threadId, approvals: ApprovalCards()) == nil)
    }

    @Test func aCardForAFinishedRunSitsRightUnderWhatThatRunSaidEvenWhenOlderRowsAreHidden() throws {
        let store = try store()
        try fill(store, messages: [message("owner-1", 1, .owner, run: "run-own"), message("wps", 2, .agent, run: "run-inbox"), message("owner-2", 3, .owner, run: "run-later")], runs: [ThreadRunSummary(runId: "run-inbox", revision: 1, status: "completed")])
        #expect(ids(store, approvalRuns: ["run-inbox"]) == ["message:owner-1", "message:wps", "approvals:run-inbox", "message:owner-2"])
        #expect(ids(store, approvalRuns: ["run-inbox"], limit: 2) == ["approvals:run-inbox", "message:owner-2"])
        #expect(ids(store, approvalRuns: ["run-inbox"], limit: 1) == ["message:owner-2"])
        #expect(ids(store, approvalRuns: ["run-unknown"]) == ["message:owner-1", "message:wps", "message:owner-2"])
    }

    @Test func aCardForARunThatSaidNothingGoesLastAndNoPendingRunAddsNothing() throws {
        let store = try store()
        try fill(store, messages: [message("wps", 1, .agent, run: "run-inbox")], runs: [ThreadRunSummary(runId: "run-inbox", revision: 1, status: "completed"), ThreadRunSummary(runId: "run-silent", revision: 1, status: "completed")])
        #expect(ids(store) == ["message:wps"])
        #expect(ids(store, approvalRuns: ["run-silent"]) == ["message:wps", "approvals:run-silent"])
    }

    private func askingForALogin(_ phase: ExecutionPhase, runStatus: String = "waiting_for_owner") throws -> ChatStore {
        let store = try store()
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [ThreadRunSummary(runId: "r", revision: 1, status: runStatus)])
        store.executions["r"] = [step("r", 1, phase)]
        return store
    }

    @Test func aWaitingRunKeepsItsCardInOneRowOfItsOwnSoTheLivePictureCannotRedrawTheButtons() throws {
        #expect(ids(try askingForALogin(.waiting), approvalRuns: ["r"]) == ["message:q", "process:r", "approvals:r"])
    }

    @Test func aCardStaysInTheSameRowWhenItsRunStartsOrStopsWaitingAndWhenThePendingListArrives() throws {
        let kept = ["message:q", "process:r", "approvals:r"]
        #expect(ids(try askingForALogin(.started, runStatus: "running"), approvalRuns: ["r"]) == kept)
        #expect(ids(try askingForALogin(.waiting), approvalRuns: ["r"]) == kept)
        #expect(ids(try askingForALogin(.waiting)) == kept)
        #expect(ids(try askingForALogin(.started, runStatus: "running")) == ["message:q", "process:r"])
    }

    @Test func theCardSitsAsFarUnderTheWaitingLineAsWhenBothSharedOneRow() throws {
        let rows = draw(try askingForALogin(.waiting), limit: screenful)
        #expect(rows.first { $0.row.id == "approvals:r" }?.placement.gapAbove == .underItsStep)
    }

    @Test func aWaitingRunGetsNoCardRowWhereTheChatCannotShowCards() throws {
        #expect(ids(try askingForALogin(.waiting), approvalRuns: ["r"], cardsShown: false) == ["message:q", "process:r"])
    }

    private func page(_ runId: String, _ sequence: Int, _ phase: ExecutionPhase) -> ExecutionRecord {
        ExecutionRecord(id: "\(runId)-\(sequence)", sequence: sequence, itemId: "\(runId)-page", kind: .tool, phase: phase, name: ProcessLine.browserToolName, occurredAt: Date(timeIntervalSince1970: 1_797_000_000 + Double(sequence)), activity: "查车票", input: #"{"action":"open","browser":"public"}"#)
    }

    @Test func thePageSitsUnderTheStepWhileHimawariWorksAndAboveTheAnswerAfterwards() throws {
        let store = try store()
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [ThreadRunSummary(runId: "r", revision: 1, status: "running")])
        store.executions["r"] = [step("r", 1, .started)]
        #expect(ids(store) == ["message:q", "process:r"])
        store.executions["r"]?.append(page("r", 2, .started))
        #expect(ids(store) == ["message:q", "process:r", "browser:r"])
        #expect(ids(store, approvalRuns: ["r"]) == ["message:q", "process:r", "browser:r", "approvals:r"])

        let answered = try self.store()
        try fill(answered, messages: [message("q", 1, .owner, run: "r"), message("a", 2, .agent, run: "r")], runs: [ThreadRunSummary(runId: "r", revision: 1, status: "completed")])
        answered.executions["r"] = [page("r", 1, .started), page("r", 2, .completed)]
        #expect(ids(answered) == ["message:q", "browser:r", "message:a"])
    }

    @Test func onlyTheLatestPageIsInTheChatAndAClosedOneIsGone() throws {
        let store = try store()
        try talk(store, rounds: 2)
        store.executions["r0"] = [page("r0", 1, .completed)]
        #expect(ids(store).filter { $0.hasPrefix("browser:") } == ["browser:r0"])
        store.executions["r1"] = [page("r1", 1, .completed)]
        #expect(ids(store).filter { $0.hasPrefix("browser:") } == ["browser:r1"])
        let rows = store.rowPage(in: threadId, approvals: ApprovalCards(), closedBrowsers: ["r1"], limit: screenful).rows
        #expect(rows.map(\.id).filter { $0.hasPrefix("browser:") }.isEmpty)
    }

    private func ownersPage(_ runId: String, on place: BrowserPlace?) -> [ExecutionRecord] {
        let at = Date(timeIntervalSince1970: 1_797_000_001)
        let step = ExecutionRecord(id: "\(runId)-1", sequence: 1, itemId: "\(runId)-page", kind: .tool, phase: .started, name: ProcessLine.browserToolName, occurredAt: at, activity: "登上账号", input: #"{"action":"open","browser":"owner","show":true}"#)
        return [step] + [place].compactMap { $0 }.map {
            ExecutionRecord(id: "\(runId)-2", sequence: 2, itemId: step.itemId, kind: .status, phase: .updated, name: $0.recordName, occurredAt: at)
        }
    }

    @Test func aStepOnTheOwnersMacBringsNoPageAndTheSameStepOnHimawarisComputerDoes() throws {
        let store = try store()
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [ThreadRunSummary(runId: "r", revision: 1, status: "running")])
        for (place, shown) in [(nil, false), (BrowserPlace.ownerMac, false), (BrowserPlace.ownComputer, true)] {
            store.executions["r"] = ownersPage("r", on: place)
            #expect(ids(store) == ["message:q", "process:r"] + (shown ? ["browser:r"] : []))
            #expect((store.latestBrowserUse(in: threadId) != nil) == shown)
            #expect((store.pageToShow(in: threadId, since: .distantPast) != nil) == shown)
        }
    }

    @Test func aMessageTheServerAcceptedShowsThinkingUntilItsRunIsListed() throws {
        let store = try store()
        try fill(store, messages: [message("a0", 1, .agent, run: "r0")], runs: [ThreadRunSummary(runId: "r0", revision: 1, status: "completed")])
        #expect(ids(store) == ["message:a0"])
        store.accepted = [outgoing("m-9")]
        #expect(ids(store) == ["message:a0", "message:m-9", "awaiting"])
        for status in ["accepted", "waiting_for_owner"] {
            try fill(store, messages: [message("a0", 1, .agent, run: "r0")], runs: [ThreadRunSummary(runId: "r0", revision: 1, status: "completed"), ThreadRunSummary(runId: "r1", revision: 1, status: status)])
            #expect(!ids(store).contains("awaiting"))
        }
    }

    @Test func aMessageSavedOnTheServerIsNotShownAgainFromWhatIsStillBeingSent() throws {
        let store = try store()
        try fill(store, messages: [message("m-1", 1, .owner)], runs: [])
        store.accepted = [outgoing("m-1"), outgoing("m-2")]
        store.queued = [outgoing("m-2"), outgoing("m-3")].map { OutboxItem(message: $0, state: .waiting, attempts: 0, lastErrorCode: nil) }
        #expect(ids(store) == ["message:m-1", "message:m-2", "awaiting", "message:m-3"])
    }

    @Test func anEmptyChatStopsBeingEmptyWithTheFirstQueuedMessage() throws {
        let store = try store()
        #expect(store.isEmptyChat(threadId))
        store.queued = [OutboxItem(message: outgoing("m-1"), state: .waiting, attempts: 0, lastErrorCode: nil)]
        #expect(!store.isEmptyChat(threadId))
    }
}
