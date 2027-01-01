import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

private enum BubbleDateText {
    static func text(_ date: Date) -> String { date.formatted(.iso8601) }
}

@MainActor
struct ChatRowsTests {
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

    @Test("I-117") func aLongChatIsGoneThroughOnceForEachChangeToItNotOnceForEachRow() throws {
        for rounds in [100, 1500] {
            let store = try store()
            try talk(store, rounds: rounds)
            _ = draw(store, limit: screenful)
            #expect(store.indexChecks == 1, "\(rounds) rounds: went through the chat \(store.indexChecks) times to draw \(screenful) rows")
            store.executions["r1"]?.append(step("r1", 3, .updated))
            store.texts["ref-q1"] = "改过的话"
            _ = draw(store, limit: screenful)
            #expect(store.indexChecks == 1)
            try talk(store, rounds: rounds)
            _ = draw(store, limit: screenful)
            _ = draw(store, limit: screenful)
            #expect(store.indexChecks == 1, "\(rounds) rounds: a chat read again unchanged was gone through \(store.indexChecks - 1) times")
        }
    }

    @Test("I-117") func aNewMessageOrRunIsDrawnRightAfterItArrives() throws {
        let store = try store()
        try talk(store, rounds: 3)
        #expect(ids(store).last == "message:a2")
        try talk(store, rounds: 4)
        #expect(ids(store).last == "message:a3")
        #expect(store.run("r3", in: threadId)?.status == "completed")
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

    private func writing(_ runId: String, _ text: String) throws -> StreamingReply {
        var reply = StreamingReply(runId: runId)
        let json = #"{"threadId":"t","runId":"\#(runId)","itemId":"answer","offset":0,"text":"\#(text)"}"#
        reply.apply(try JSONDecoder().decode(ExecutionText.self, from: Data(json.utf8)))
        return reply
    }

    private func quoted(_ store: ChatStore) -> [String: String] {
        Dictionary(uniqueKeysWithValues: draw(store, limit: screenful).compactMap { row in row.quote?.targetId.map { (row.row.id, $0) } })
    }

    @Test func aCardForAFinishedRunSitsRightUnderWhatThatRunSaidEvenWhenOlderRowsAreHidden() throws {
        let store = try store()
        try fill(store, messages: [message("owner-1", 1, .owner, run: "run-own"), message("wps", 2, .agent, run: "run-inbox"), message("owner-2", 3, .owner, run: "run-later")], runs: [round("run-inbox", of: nil, .done)])
        #expect(ids(store, approvalRuns: ["run-inbox"]) == ["message:owner-1", "message:wps", "approvals:run-inbox", "message:owner-2"])
        #expect(ids(store, approvalRuns: ["run-inbox"], limit: 2) == ["approvals:run-inbox", "message:owner-2"])
        #expect(ids(store, approvalRuns: ["run-inbox"], limit: 1) == ["message:owner-2"])
        #expect(ids(store, approvalRuns: ["run-unknown"]) == ["message:owner-1", "message:wps", "message:owner-2"])
    }

    @Test func aRunThatAnsweredNoQuestionAndSaidNothingPutsNothingInTheChat() throws {
        let store = try store()
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [round("mail", of: nil, .waiting)])
        #expect(ids(store, approvalRuns: ["mail"]) == ["message:q"])
    }

    private func asking(_ line: ProcessLine) throws -> ChatStore {
        let store = try store()
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [round("r", of: "q", line)])
        return store
    }

    @Test func aWaitingRunKeepsItsCardInOneRowOfItsOwnAndTheCardAloneSaysItWaits() throws {
        #expect(ids(try asking(.waiting), approvalRuns: ["r"]) == ["message:q", "approvals:r"])
    }

    @Test func aCardKeepsItsRowWhenItsRunStartsOrStopsWaitingAndTheLineIsOnlyLeftOutWhileTheCardSaysIt() throws {
        let withLine = ["message:q", "job:q", "approvals:r"]
        #expect(ids(try asking(working), approvalRuns: ["r"]) == withLine)
        #expect(ids(try asking(.waiting), approvalRuns: ["r"]) == ["message:q", "approvals:r"])
        #expect(ids(try asking(.waiting)) == withLine)
        #expect(ids(try asking(.waiting), approvalRuns: ["another"]) == withLine)
        #expect(ids(try asking(working)) == ["message:q", "job:q"])
    }

    @Test("ADR 0430") func theCardOfAWaitingJobIsPartOfThatMatter() throws {
        let rows = draw(try asking(.waiting), limit: screenful)
        #expect(rows.first { $0.row.id == "approvals:r" }?.placement.gapAbove == .sameMatter)
    }

    @Test func aWaitingRunGetsNoCardRowWhereTheChatCannotShowCards() throws {
        #expect(ids(try asking(.waiting), approvalRuns: ["r"], cardsShown: false) == ["message:q", "job:q"])
    }

    @Test func aMessageTheServerAcceptedKeepsOneLineUnderItWhenItsRunIsListed() throws {
        let store = try store()
        try fill(store, messages: [message("a0", 1, .agent, run: "r0")], runs: [round("r0", of: nil, .done)])
        #expect(ids(store) == ["message:a0"])
        store.accepted = [outgoing("m-9")]
        #expect(ids(store) == ["message:a0", "message:m-9", "job:m-9"])
        for line in [ProcessLine.queued, working, .waiting] {
            try fill(store, messages: [message("a0", 1, .agent, run: "r0"), message("m-9", 2, .owner, run: "r1")], runs: [round("r0", of: nil, .done), round("r1", of: "m-9", line)])
            #expect(ids(store).prefix(3) == ["message:a0", "message:m-9", "job:m-9"])
        }
    }

    @Test("I-261223-ow8q") func theOldJobsStepsNeverShowUnderTheNewQuestion() throws {
        let store = try store()
        try fill(store, messages: [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2")], runs: [round("r1", of: "old", working, inBackground: true), round("r2", of: "new", .queued)])
        store.executions["r1"] = [step("r1", 1, .started)]
        #expect(ids(store) == ["message:old", "job:old", "message:new", "job:new"])
        let jobs = store.rowPage(in: threadId, approvals: ApprovalCards(), limit: screenful).rows.compactMap { row -> JobRow? in
            if case let .job(job) = row { job } else { nil }
        }
        #expect(jobs.map(\.step?.title) == ["查新干线", nil])
        #expect(jobs.map(\.line) == [working, .queued])
    }

    private func said(_ kind: RoundProgress.Receipt.Kind, run runId: String = "r2", status: String, line: ProcessLine) -> ThreadRunSummary {
        ThreadRunSummary(runId: runId, revision: 2, status: status, progress: RoundProgress(messageId: "pink", forMessageId: "pink", receivedAt: start, line: line, receipt: .init(kind: kind, jobRunId: "r1", jobMessageId: "game", heardAt: kind == .joined ? start : nil)))
    }

    @Test("ADR 0418") func theReceiptSitsRightUnderTheWordsItIsForAndNowhereElse() throws {
        let store = try store()
        let talk = [message("game", 1, .owner, run: "r1"), message("pink", 2, .owner, run: "r2")]
        try fill(store, messages: talk, runs: [round("r1", of: "game", working), said(.joined, status: "cancelled", line: .done)])
        #expect(ids(store) == ["message:game", "message:pink", "receipt:pink", "job:game"])
        #expect(note(store) == .heard(job: nil))
        for kind in [RoundProgress.Receipt.Kind.sending, .waitingForStep] {
            try fill(store, messages: talk, runs: [round("r1", of: "game", working), said(kind, status: "accepted", line: .queued)])
            #expect(ids(store) == ["message:game", "job:game", "message:pink", "receipt:pink"], "words on their way also say they are in line")
        }
        try fill(store, messages: talk, runs: [round("r1", of: "game", working, inBackground: true), said(.separate, status: "running", line: working)])
        #expect(ids(store) == ["message:game", "job:game", "message:pink", "job:pink"], "a separate matter says so although its own line is right there")
        try fill(store, messages: talk, runs: [round("r1", of: "game", working), round("r2", of: "pink", working)])
        #expect(!ids(store).contains { $0.hasPrefix("receipt:") }, "words nobody judged carry a receipt")
    }

    private func note(_ store: ChatStore) -> ReceiptRow.Note? {
        store.receiptRows(in: threadId)["pink"]?.note
    }

    private func answered(_ id: String, _ sequence: Int, run: String, at: String) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: .agent, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: run, committedAt: at)
    }

    @Test("ADR 0430") func heardStaysUntilTheJobWritesNewWordsAndForeverIfItFailed() throws {
        let store = try store()
        let talk = [message("game", 1, .owner, run: "r1"), message("pink", 2, .owner, run: "r2")]
        let before = BubbleDateText.text(start.addingTimeInterval(-60)), after = BubbleDateText.text(start.addingTimeInterval(60))
        let heard = said(.joined, status: "cancelled", line: .done)
        try fill(store, messages: talk + [answered("first", 3, run: "r1", at: before)], runs: [round("r1", of: "game", working), heard])
        #expect(note(store) == .heard(job: nil), "words written before the owner spoke count as following them")
        try fill(store, messages: talk + [answered("next", 3, run: "r1", at: after)], runs: [round("r1", of: "game", working), heard])
        #expect(note(store) == nil)
        for wrong in [ProcessLine.failed(RunFailure(reasonCode: "X", triedAgain: false)), .stopped] {
            try fill(store, messages: talk, runs: [round("r1", of: "game", wrong), heard])
            #expect(note(store) == .heard(job: nil), "a job that stopped takes away that it heard the words")
        }
        try fill(store, messages: talk + [answered("again", 3, run: "r1b", at: after)], runs: [round("r1", of: "game", .stopped), round("r1b", of: "game", .done), heard])
        #expect(note(store) == nil, "the job tried again followed the words and they still say heard")
        try fill(store, messages: talk, runs: [round("r1", of: "game", .done), heard])
        #expect(note(store) == nil)
    }

    @Test("ADR 0430") func heardNamesTheJobOnlyWhenMoreThanOneIsGoingOn() throws {
        let store = try store()
        let talk = [message("game", 1, .owner, run: "r1"), message("letter", 2, .owner, run: "r3"), message("pink", 3, .owner, run: "r2")]
        try fill(store, messages: talk, runs: [round("r1", of: "game", working), round("r3", of: "letter", working), said(.joined, status: "cancelled", line: .done)])
        #expect(note(store) == .heard(job: "说的话 game"))
        #expect(ids(store) == ["message:game", "message:letter", "job:letter", "message:pink", "receipt:pink", "job:game"])
    }

    @Test("ADR 0430") func whatJustGotDoneSaysSoOnlyWhileItIsBeingChanged() throws {
        let store = try store()
        let talk = [message("game", 1, .owner, run: "r1"), message("pink", 2, .owner, run: "r2")]
        try fill(store, messages: talk, runs: [round("r1", of: "game", .done), said(.jobDone, status: "running", line: working)])
        #expect(note(store) == .jobDone)
        try fill(store, messages: talk, runs: [round("r1", of: "game", .done), said(.jobDone, status: "completed", line: .done)])
        #expect(note(store) == nil)
    }

    @Test("ADR 0430") func theMenuOffersEveryJobItCouldHaveBeenAndSettingItApart() throws {
        let store = try store()
        let talk = [message("game", 1, .owner, run: "r1"), message("letter", 2, .owner, run: "r3"), message("pink", 3, .owner, run: "r2")]
        try fill(store, messages: talk, runs: [round("r1", of: "game", working), round("r3", of: "letter", working), said(.joined, status: "cancelled", line: .done)])
        let game = ReceiptJob(id: "r1", name: "说的话 game"), letter = ReceiptJob(id: "r3", name: "说的话 letter")
        func choices(_ id: String) -> WordsChoices? { draw(store, limit: screenful).first { $0.row.id == "message:\(id)" }?.choices }
        #expect(choices("pink") == WordsChoices(mayStandApart: true, jobs: [letter]))
        #expect(choices("game") == nil && choices("letter") == nil, "words nobody judged can be corrected")
        try fill(store, messages: talk, runs: [round("r1", of: "game", working, inBackground: true), round("r3", of: "letter", working, inBackground: true), said(.separate, status: "running", line: working)])
        #expect(choices("pink") == WordsChoices(mayStandApart: false, jobs: [game, letter]))
    }

    @Test("ADR 0418") func correctingAReceiptOffersEveryJobGoingOnAndTellsTheServerWhichOne() async throws {
        let store = try store()
        let talk = [message("game", 1, .owner, run: "r1"), message("letter", 2, .owner, run: "r3"), message("pink", 3, .owner, run: "r2")]
        let own = said(.separate, status: "running", line: working)
        try fill(store, messages: talk, runs: [round("r1", of: "game", working, inBackground: true), round("r3", of: "letter", working, inBackground: true), own])
        let receipt = try #require(store.receipts(in: threadId)["pink"])
        #expect(store.jobsTheseWordsMayChange("pink", receipt: receipt, in: threadId) == [ReceiptJob(id: "r1", name: "说的话 game"), ReceiptJob(id: "r3", name: "说的话 letter")])
        try fill(store, messages: talk, runs: [round("r1", of: "game", .done), round("r3", of: "letter", .done), own])
        #expect(store.jobsTheseWordsMayChange("pink", receipt: receipt, in: threadId).map(\.id) == ["r1"], "a job that is over cannot be named any more")
        actor Asked { var words: [String?] = []; func add(_ word: String?) { words.append(word) } }
        let asked = Asked()
        try await store.placeWords("pink", changing: "r1", in: threadId) { threadId, messageId, job in
            for word in [threadId, messageId, job] { await asked.add(word) }
        }
        #expect(await asked.words == [threadId, "pink", "r1"])
        await #expect(throws: CancellationError.self) {
            try await store.placeWords("pink", changing: nil, in: threadId) { _, _, _ in throw CancellationError() }
        }
        #expect(note(store) == .notMoved, "a correction that did not go through says nothing under the words")
        try await store.placeWords("pink", changing: nil, in: threadId) { _, _, _ in }
        #expect(note(store) == nil)
    }

    private func browsing(_ runId: String) -> [ExecutionRecord] { page(runId, on: .ownComputer) }

    @Test func theSmallPictureSitsUnderTheQuestionOfTheJobThatUsesTheBrowserNotUnderTheNewestOne() throws {
        let store = try store()
        let asked = [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2")]
        try fill(store, messages: asked, runs: [round("r1", of: "old", working, inBackground: true), round("r2", of: "new", working)])
        store.executions["r1"] = browsing("r1")
        #expect(ids(store) == ["message:old", "job:old", "browser:r1", "message:new", "job:new"])
        try fill(store, messages: asked, runs: [round("r1", of: "old", .waiting, inBackground: true), round("r2", of: "new", working)])
        #expect(ids(store) == ["message:old", "job:old", "browser:r1", "approvals:r1", "message:new", "job:new"])
        let closed = store.rowPage(in: threadId, approvals: ApprovalCards(), closedBrowsers: ["r1"], limit: screenful).rows.map(\.id)
        #expect(!closed.contains("browser:r1"))
    }

    @Test func onceTheJobIsDoneThePictureSitsAboveItsAnswerWhereverTheAnswerCameBack() throws {
        let store = try store()
        try fill(store, messages: [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2"), message("a2", 3, .agent, run: "r2"), message("a1", 4, .agent, run: "r1")], runs: [round("r1", of: "old", .done), round("r2", of: "new", .done)])
        store.executions["r1"] = browsing("r1")
        #expect(ids(store) == ["message:old", "job:old", "message:new", "message:a2", "browser:r1", "message:a1"])
        #expect(gaps(store) == ["message:old": .none, "job:old": .sameMatter, "message:new": .newMatter, "message:a2": .answer, "browser:r1": .newMatter, "message:a1": .sameMatter])
    }

    @Test func onlyTheLatestPageIsInTheChatAndAClosedOneIsGone() throws {
        let store = try store()
        try talk(store, rounds: 2)
        store.executions["r0"] = browsing("r0")
        #expect(ids(store).filter { $0.hasPrefix("browser:") } == ["browser:r0"])
        store.executions["r1"] = browsing("r1")
        #expect(ids(store).filter { $0.hasPrefix("browser:") } == ["browser:r1"])
        let rows = store.rowPage(in: threadId, approvals: ApprovalCards(), closedBrowsers: ["r1"], limit: screenful).rows
        #expect(rows.map(\.id).filter { $0.hasPrefix("browser:") }.isEmpty)
    }

    private func page(_ runId: String, on place: BrowserPlace?) -> [ExecutionRecord] {
        let step = ExecutionRecord(id: "\(runId)-1", sequence: 1, itemId: "\(runId)-page", kind: .tool, phase: .started, name: ProcessStep.browserToolName, occurredAt: start, activity: "登上账号", input: #"{"action":"open","show":true}"#)
        return [step] + [place].compactMap { $0 }.map {
            ExecutionRecord(id: "\(runId)-2", sequence: 2, itemId: step.itemId, kind: .status, phase: .updated, name: $0.recordName, occurredAt: start)
        }
    }

    @Test func aStepOnTheOwnersMacBringsNoPageAndTheSameStepOnHimawarisComputerDoes() throws {
        let store = try store()
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [round("r", of: "q", working)])
        for (place, shown) in [(nil, false), (BrowserPlace.ownerMac, false), (BrowserPlace.ownComputer, true)] {
            store.executions["r"] = page("r", on: place)
            #expect(ids(store) == ["message:q", "job:q"] + (shown ? ["browser:r"] : []))
            #expect((store.latestBrowserRun(in: threadId) != nil) == shown)
            #expect((store.pageToShow(in: threadId, since: .distantPast) != nil) == shown)
        }
    }

    @Test func onlyARoundThatJustGotDoneCountsAsFinishedWithTheWholeTimeTheOwnerWaited() throws {
        let store = try store()
        let asked = [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2")]
        try fill(store, messages: asked, runs: [round("r1", of: "old", working), round("r2", of: "new", working)])
        let before = store.roundsUnderWay(in: threadId)
        #expect(Set(before.keys) == ["r1", "r2"])
        let now = start.addingTimeInterval(90)
        #expect(store.waited(forRoundsDoneSince: before, in: threadId, now: now) == nil)
        try fill(store, messages: asked, runs: [round("r1", of: "old", .stopped), round("r2", of: "new", working)])
        #expect(store.waited(forRoundsDoneSince: before, in: threadId, now: now) == nil, "a stopped round counts as finished")
        try fill(store, messages: asked, runs: [round("r1", of: "old", .stopped), round("r2", of: "new", .done)])
        #expect(store.waited(forRoundsDoneSince: before, in: threadId, now: now) == 90)
        #expect(store.waited(forRoundsDoneSince: store.roundsUnderWay(in: threadId), in: threadId, now: now) == nil)
    }

    private func line(_ store: ChatStore, of messageId: String) -> ProcessLine? {
        for case let .job(job) in draw(store, limit: 60).map(\.row) where job.messageId == messageId { return job.line }
        return nil
    }

    @Test func tryingAgainShowsAtOnceInTheSamePlaceEvenWithLaterQuestionsAndComesBackIfItCouldNotStart() async throws {
        struct Refused: Error {}
        let store = try store()
        let wrong = ProcessLine.failed(RunFailure(reasonCode: "PI_MODEL_UNAVAILABLE", triedAgain: false))
        try fill(store, messages: [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2")], runs: [round("r1", of: "old", wrong), round("r2", of: "new", .done)])
        let before = ids(store)
        let pressed = Date()
        await #expect(throws: Refused.self) {
            try await store.tryAgain("r1", in: self.threadId) { threadId, runId in
                try await MainActor.run {
                    #expect(threadId == self.threadId && runId == "r1")
                    #expect(self.ids(store) == before)
                    guard case let .working(doing) = self.line(store, of: "old") else {
                        Issue.record("the line does not change when it is tried again")
                        return
                    }
                    #expect(doing.activity == .preparing && doing.startedAt >= pressed)
                    #expect(self.line(store, of: "new") != self.line(store, of: "old"))
                }
                throw Refused()
            }
        }
        #expect(line(store, of: "old") == wrong)
        #expect(ids(store) == before)
    }

    @Test func onlyARoundThatFailedShowsWhatTheProviderSaid() throws {
        let store = try store()
        let words = #"{"provider":"opencode-go","reason":"refused","httpStatus":403,"detail":"The subscription has ended.","defaultAlsoRefused":false}"#
        store.executions["r1"] = [ExecutionRecord(id: "f1", sequence: 1, itemId: "f1", kind: .status, phase: .failed, name: RunFailure.recordName, text: "PI_MODEL_REFUSED", occurredAt: start, output: words)]
        func shown() -> RunFailure.Refusal? {
            for case let .job(job) in draw(store, limit: 60).map(\.row) where job.runId == "r1" { return job.refusal }
            return nil
        }
        let asked = [message("old", 1, .owner, run: "r1")]
        try fill(store, messages: asked, runs: [round("r1", of: "old", .failed(RunFailure(reasonCode: "PI_MODEL_REFUSED", triedAgain: false)))])
        #expect(shown()?.provider == "opencode-go")
        try fill(store, messages: asked, runs: [round("r1", of: "old", working)])
        #expect(shown() == nil, "a round that is being tried again still shows why it failed before")
    }

    @Test func aSecondTapWhileTheFirstIsOnItsWayStartsNothing() async throws {
        let store = try store()
        try fill(store, messages: [message("old", 1, .owner, run: "r1")], runs: [round("r1", of: "old", .failed(RunFailure(reasonCode: "X", triedAgain: false)))])
        let taps = Taps()
        try await store.tryAgain("r1", in: threadId) { threadId, runId in
            await taps.add()
            try await store.tryAgain(runId, in: threadId) { _, _ in await taps.add() }
        }
        #expect(await taps.count == 1)
    }

    private actor Taps {
        private(set) var count = 0
        func add() { count += 1 }
    }

    @Test func anAnswerStandsUnderItsQuestionUnlessALaterOneWasAnsweredFirstAndThenItQuotesTheOldOne() throws {
        let store = try store()
        let asked = [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2")]
        try fill(store, messages: asked, runs: [round("r1", of: "old", working), round("r2", of: "new", working)])
        store.streaming[threadId] = [try writing("r1", "旧的好了"), try writing("r2", "新的好了")]
        #expect(ids(store) == ["message:old", "streaming:r1", "job:old", "message:new", "streaming:r2", "job:new"])
        #expect(quoted(store).isEmpty)

        let answering = ProcessLine.working(ProcessLine.Doing(activity: .answering, startedAt: start))
        try fill(store, messages: asked + [message("a2", 3, .agent, run: "r2")], runs: [round("r1", of: "old", answering), round("r2", of: "new", .done)])
        store.streaming[threadId] = [try writing("r1", "旧的好了")]
        #expect(ids(store) == ["message:old", "job:old", "message:new", "message:a2", "streaming:r1"])
        #expect(quoted(store) == ["streaming:r1": "old"])
        #expect(pointer(store) == .writing(runId: "r1"))

        try fill(store, messages: asked + [message("a2", 3, .agent, run: "r2"), message("a1", 4, .agent, run: "r1")], runs: [round("r1", of: "old", .done), round("r2", of: "new", .done)])
        store.streaming.replace(with: [:])
        #expect(ids(store) == ["message:old", "job:old", "message:new", "message:a2", "message:a1"])
        #expect(quoted(store) == ["message:a1": "old"])
        #expect(pointer(store) == .said(messageId: "a1"))
        #expect(gaps(store) == ["message:old": .none, "job:old": .sameMatter, "message:new": .newMatter, "message:a2": .answer, "message:a1": .newMatter])
    }

    private func pointer(_ store: ChatStore) -> TranscriptLayout.AnsweredBelow? {
        for case let .job(job) in draw(store, limit: screenful).map(\.row) { return job.answeredBelow }
        return nil
    }

    private func gaps(_ store: ChatStore) -> [String: BubbleGap] {
        Dictionary(uniqueKeysWithValues: draw(store, limit: screenful).map { ($0.row.id, $0.placement.gapAbove) })
    }

    @Test("ADR 0430") func anAnswerIsReportedOnceItsWordsAreInTheChatAndOnlyForAQuestion() throws {
        let store = try store()
        let asked = [message("old", 1, .owner, run: "r1"), message("new", 2, .owner, run: "r2")]
        try fill(store, messages: asked, runs: [round("r1", of: "old", working), round("r2", of: "new", working), round("mail", of: nil, working)])
        let before = store.roundsUnderWay(in: threadId)
        try fill(store, messages: asked, runs: [round("r1", of: "old", .done), round("r2", of: "new", .stopped), round("mail", of: nil, .done)])
        let state = TranscriptState()
        state.expect(store.roundsFinished(since: before, in: threadId))
        #expect(store.answers(ofRounds: state.expected, in: threadId).isEmpty, "an answer whose words are not here yet is said to be ready")
        try fill(store, messages: asked + [message("a1", 3, .agent, run: "r1"), message("tip", 4, .agent, run: "mail")], runs: [round("r1", of: "old", .done), round("r2", of: "new", .stopped), round("mail", of: nil, .done)])
        let ready = FinishedAnswer(messageId: "a1", runId: "r1", question: "old")
        #expect(store.answers(ofRounds: state.expected, in: threadId) == [ready])

        state.finished([ready])
        #expect(!state.expected.contains("r1"))
        #expect(state.answerOffScreen == nil, "the button shows before anyone looked where the answer is")
        state.found("message:a1", .above)
        #expect(state.answerOffScreen?.answer == ready)
        state.found("message:other", .onScreen)
        #expect(state.answerOffScreen != nil)
        state.found("message:a1", .onScreen)
        #expect(state.answerOffScreen == nil && state.watched == nil)

        state.finished([ready])
        state.found("message:a1", .onScreen)
        #expect(state.answerOffScreen == nil, "an answer already on the screen brings the button")
    }

    @Test("ADR 0430") func anAnswerCountsAsSeenOnceAFingerWidthOfItShows() {
        #expect(AnswerSpot.of(top: 100, height: 60, shownFrom: 90, to: 700) == .onScreen)
        #expect(AnswerSpot.of(top: 20, height: 60, shownFrom: 90, to: 700) == .above)
        #expect(AnswerSpot.of(top: 690, height: 300, shownFrom: 90, to: 700) == .below)
        #expect(AnswerSpot.of(top: -900, height: 2_000, shownFrom: 90, to: 700) == .onScreen)
        #expect(AnswerSpot.of(top: 640, height: 300, shownFrom: 90, to: 700) == .onScreen)
        #expect(AnswerSpot.of(top: 660, height: 20, shownFrom: 90, to: 700) == .onScreen)
    }

    @Test func theLineGivesWayToTheAnswerBeingWrittenAndComesBackWhenItStops() throws {
        let answering = ProcessLine.working(ProcessLine.Doing(activity: .answering, startedAt: start))
        let store = try asking(answering)
        #expect(ids(store) == ["message:q", "job:q"])
        store.streaming[threadId] = [try writing("r", "好的")]
        #expect(ids(store) == ["message:q", "streaming:r"])
        store.offlineShown = true
        #expect(ids(store) == ["message:q", "streaming:r", "job:q"], "an answer cut off by the connection has nowhere to say so")
        store.offlineShown = false
        try fill(store, messages: [message("q", 1, .owner, run: "r")], runs: [round("r", of: "q", working)])
        #expect(ids(store) == ["message:q", "streaming:r", "job:q"])
    }

    @Test func aMessageSavedOnTheServerIsNotShownAgainFromWhatIsStillBeingSent() throws {
        let store = try store()
        try fill(store, messages: [message("m-1", 1, .owner)], runs: [])
        store.accepted = [outgoing("m-1"), outgoing("m-2")]
        store.queued = [outgoing("m-2"), outgoing("m-3")].map { OutboxItem(message: $0, state: .waiting, attempts: 0, lastErrorCode: nil) }
        #expect(ids(store) == ["message:m-1", "message:m-2", "job:m-2", "message:m-3"])
    }

    @Test func anEmptyChatStopsBeingEmptyWithTheFirstQueuedMessage() throws {
        let store = try store()
        #expect(store.isEmptyChat(threadId))
        store.queued = [OutboxItem(message: outgoing("m-1"), state: .waiting, attempts: 0, lastErrorCode: nil)]
        #expect(!store.isEmptyChat(threadId))
    }

    private func spot(_ id: String, _ role: MessageRole, becomes: String? = nil) -> VoiceCaptions.Spot {
        VoiceCaptions.Spot(id: id, role: role, becomes: becomes, cut: false)
    }

    private func ids(_ store: ChatStore, captions: [VoiceCaptions.Spot]) -> [String] {
        store.rowPage(in: threadId, approvals: ApprovalCards(pending: []), captions: captions, limit: 60).rows.map(\.id)
    }

    @Test func whatIsBeingSaidSitsBelowTheChatUntilItsMessageCanBeRead() throws {
        let store = try store()
        let kept = [message("q", 1, .owner), message("a", 2, .agent)]
        try fill(store, messages: kept, runs: [])
        let said = [spot("o1", .owner, becomes: "m3"), spot("r1", .agent)]
        #expect(ids(store, captions: said) == ["message:q", "message:a", "caption:o1", "caption:r1"])

        try fill(store, messages: kept + [message("m3", 3, .owner)], runs: [])
        store.texts["ref-m3"] = nil
        #expect(ids(store, captions: said) == ["message:q", "message:a", "caption:o1", "caption:r1"])

        store.texts["ref-m3"] = "明天提醒我"
        #expect(ids(store, captions: said) == ["message:q", "message:a", "message:m3", "caption:r1"])
        #expect(ids(store, captions: []) == ["message:q", "message:a", "message:m3"])
    }

    @Test func aCaptionTurningIntoItsMessageDoesNotRiseAgain() {
        #expect(TranscriptArrivals.atTheEnd(from: ["message:a", "caption:o1"], to: ["message:a", "message:m3"]) == nil)
        #expect(TranscriptArrivals.atTheEnd(from: ["message:a", "caption:o1"], to: ["message:a", "caption:o1", "caption:r1"]) == [2])
    }
}
