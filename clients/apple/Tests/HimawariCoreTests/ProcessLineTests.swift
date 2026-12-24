import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct ProcessLineTests {
    @Test func onlyAThinkingOrWorkingRunIsInProgress() {
        #expect(ProcessLine.thinking.isInProgress)
        #expect(ProcessLine.preparing.isInProgress)
        #expect(ProcessLine.answering.isInProgress)
        #expect(ProcessLine.make(records: [record(1, "a", .started, at: 0)], runStatus: "running").isInProgress)
        #expect(!ProcessLine.make(records: [record(1, "a", .completed, at: 0)], runStatus: "completed").isInProgress)
        #expect(!ProcessLine.make(records: [], runStatus: "failed").isInProgress)
        #expect(!ProcessLine.make(records: [], runStatus: "cancelled").isInProgress)
    }

    private func record(_ sequence: Int, _ item: String, _ phase: ExecutionPhase, at second: TimeInterval, kind: ExecutionRecordKind = .tool, activity: String? = nil, icon: String? = nil) -> ExecutionRecord {
        ExecutionRecord(
            id: "r\(sequence)",
            sequence: sequence,
            itemId: item,
            kind: kind,
            phase: phase,
            name: "tool_\(item)",
            occurredAt: Date(timeIntervalSince1970: 1_800_000_000 + second),
            activity: activity,
            activityIcon: icon
        )
    }

    @Test func aFinishedAnswerThatDidNothingShowsNoProcessRow() {
        #expect(ProcessLine.make(records: [], runStatus: "completed").hasNothingToShow)
        #expect(ProcessLine.make(records: [record(1, "s", .started, at: 0, kind: .message)], runStatus: "completed").hasNothingToShow)
        #expect(!ProcessLine.make(records: [record(1, "a", .completed, at: 0)], runStatus: "completed").hasNothingToShow)
        #expect(!ProcessLine.make(records: [], runStatus: "failed").hasNothingToShow)
        #expect(!ProcessLine.make(records: [], runStatus: "cancelled").hasNothingToShow)
        #expect(!ProcessLine.make(records: [], runStatus: "running").hasNothingToShow)
    }

    @Test func aFinishedRunLeavesTheTranscriptAndItsStepsMoveToTheMessageMenu() {
        let done = ProcessLine.make(records: [record(1, "a", .started, at: 0, activity: "正在看日历", icon: "calendar"), record(2, "a", .completed, at: 1)], runStatus: "completed")
        #expect(!done.showsInTranscript)
        #expect(done.finishedSteps?.map(\.title) == ["正在看日历"])
    }

    @Test func aRunningFailedOrStoppedRunStaysInTheTranscriptWithNoMenuSteps() {
        let running = ProcessLine.make(records: [record(1, "a", .started, at: 0, activity: "正在看日历", icon: "calendar")], runStatus: "running")
        let failed = ProcessLine.make(records: [record(1, "a", .completed, at: 0)], runStatus: "failed")
        let stopped = ProcessLine.make(records: [record(1, "a", .completed, at: 0)], runStatus: "cancelled")
        for line in [running, failed, stopped, .thinking] {
            #expect(line.showsInTranscript)
            #expect(line.finishedSteps == nil)
        }
    }

    private func browsing(_ activity: String, tool: String = ProcessLine.browserToolName) -> ExecutionRecord {
        ExecutionRecord(id: "b", sequence: 2, itemId: "b", kind: .tool, phase: .started, name: tool, occurredAt: Date(timeIntervalSince1970: 1_800_000_002), activity: activity, input: #"{"browser":"public"}"#)
    }

    @Test func aStopInTheBrowserKeepsTheStepItStoppedAt() {
        let looked = record(1, "a", .completed, at: 0, activity: "正在看日历", icon: "calendar")
        #expect(ProcessLine.make(records: [looked, browsing("选 12 月 29 日")], runStatus: "cancelled").stoppedInBrowser?.title == "选 12 月 29 日")
    }

    @Test func aStopOutsideTheBrowserOrAnotherEndingNamesNoBrowserStep() {
        let step = browsing("选 12 月 29 日")
        #expect(ProcessLine.make(records: [browsing("写文件", tool: "write")], runStatus: "cancelled").stoppedInBrowser == nil)
        #expect(ProcessLine.make(records: [], runStatus: "cancelled").stoppedInBrowser == nil)
        #expect(ProcessLine.make(records: [step], runStatus: "completed").stoppedInBrowser == nil)
        #expect(ProcessLine.make(records: [step], runStatus: "running").stoppedInBrowser == nil)
    }

    private func browsing(as profile: String, on place: BrowserPlace?) -> [ExecutionRecord] {
        let at = Date(timeIntervalSince1970: 1_800_000_002)
        return [
            ExecutionRecord(id: "o", sequence: 2, itemId: "o", kind: .tool, phase: .started, name: ProcessLine.browserToolName, occurredAt: at, activity: "登上账号", input: #"{"browser":"\#(profile)"}"#),
            ExecutionRecord(id: "t", sequence: 2, itemId: "o", kind: .status, phase: .updated, name: BrowserPlace.titleRecordName, text: "在你 Mac 上打开 a.jp", occurredAt: at),
        ] + [place].compactMap { $0 }.map {
            ExecutionRecord(id: "p", sequence: 3, itemId: "o", kind: .status, phase: .updated, name: $0.recordName, occurredAt: at)
        }
    }

    @Test func aStepOnTheOwnersMacSaysSo() {
        let step = ProcessLine.steps(from: browsing(as: "owner", on: .ownerMac)).first
        #expect(step?.isOnOwnerMac == true)
        #expect(step?.titleOnOwnerMac == "在你 Mac 上打开 a.jp")
        #expect(ProcessLine.steps(from: browsing(as: "owner", on: .ownComputer)).first?.isOnOwnerMac == false)
    }

    @Test(arguments: ["running", "awaiting_approval"])
    func thereIsAPageToWatchOnlyOnHimawarisOwnComputer(status: String) {
        func watched(as profile: String, on place: BrowserPlace?) -> BrowserProfile? {
            var records = browsing(as: profile, on: place)
            if status == "awaiting_approval" {
                records.append(ExecutionRecord(id: "w", sequence: 4, itemId: "o", kind: .tool, phase: .waiting, name: ProcessLine.browserToolName, occurredAt: Date(timeIntervalSince1970: 1_800_000_004), input: #"{"browser":"\#(profile)"}"#))
            }
            return ProcessLine.make(records: records, runStatus: status).watchableBrowser
        }
        #expect(watched(as: "owner", on: .ownerMac) == nil)
        #expect(watched(as: "owner", on: nil) == nil)
        #expect(watched(as: "owner", on: .ownComputer) == .owner)
        #expect(watched(as: "public", on: nil) == .public)
    }

    @Test func waitingForAnAnswerKeepsWhichComputerTheStepIsOn() {
        let records = [
            ExecutionRecord(id: "o", sequence: 1, itemId: "o", kind: .tool, phase: .started, name: ProcessLine.browserToolName, occurredAt: Date(timeIntervalSince1970: 1_800_000_002), activity: "登上账号", input: #"{"browser":"owner"}"#),
            marker(2, BrowserPlace.ownerMac.recordName),
            ExecutionRecord(id: "w", sequence: 3, itemId: "w", kind: .status, phase: .waiting, name: "runtime.suspended", occurredAt: Date(timeIntervalSince1970: 1_800_000_004)),
        ]
        guard case let .waiting(step) = ProcessLine.make(records: records, runStatus: "awaiting_approval") else {
            Issue.record("the step is not waiting")
            return
        }
        #expect(step.title == "登上账号")
        #expect(step.isOnOwnerMac == false)
        let mine = records.map { $0.kind == .status && $0.phase == .updated ? ExecutionRecord(id: $0.id, sequence: $0.sequence, itemId: "o", kind: $0.kind, phase: $0.phase, name: $0.name, occurredAt: $0.occurredAt) : $0 }
        guard case let .waiting(onMac) = ProcessLine.make(records: mine, runStatus: "awaiting_approval") else {
            Issue.record("the step is not waiting")
            return
        }
        #expect(onMac.isOnOwnerMac)
    }

    private func marker(_ sequence: Int, _ name: String, phase: ExecutionPhase = .updated) -> ExecutionRecord {
        ExecutionRecord(id: "m\(sequence)", sequence: sequence, itemId: "m\(sequence)", kind: .status, phase: phase, name: name, occurredAt: Date(timeIntervalSince1970: 1_800_000_000 + Double(sequence)))
    }

    @Test func beforeTheModelThinksTheRowSaysItIsGettingReadyNotThinking() {
        #expect(ProcessLine.make(records: [], runStatus: "running") == .preparing)
        #expect(ProcessLine.make(records: [record(1, "m", .started, at: 0, kind: .message)], runStatus: "running") == .preparing)
        #expect(ProcessLine.make(records: [marker(1, "primary", phase: .started), marker(2, "runtime.turn_started")], runStatus: "running") == .preparing)
    }

    @Test func theRowSaysThinkingOnlyWhileTheModelThinks() {
        let started = [marker(1, "primary", phase: .started), marker(2, "runtime.turn_started"), marker(3, "runtime.thinking.started")]
        #expect(ProcessLine.make(records: started, runStatus: "running") == .thinking)
        #expect(ProcessLine.make(records: started + [marker(4, "runtime.thinking.ended")], runStatus: "running") == .preparing)
        #expect(ProcessLine.make(records: started + [marker(4, "runtime.thinking.ended"), marker(5, "runtime.text.started")], runStatus: "running") == .answering)
    }

    @Test func aNewModelTurnAfterAStepShowsWhatTheModelIsDoingAndANewStepTakesOver() {
        let afterStep = [
            record(1, "a", .started, at: 0, activity: "正在看日历", icon: "calendar"),
            record(2, "a", .completed, at: 1),
            marker(3, "runtime.turn_started"),
            marker(4, "runtime.thinking.started"),
        ]
        #expect(ProcessLine.make(records: afterStep, runStatus: "running") == .thinking)
        guard case let .working(current, _) = ProcessLine.make(records: afterStep + [record(5, "b", .started, at: 5, activity: "正在查新干线", icon: "train")], runStatus: "running") else {
            Issue.record("expected working")
            return
        }
        #expect(current.title == "正在查新干线")
        guard case .working = ProcessLine.make(records: Array(afterStep.prefix(2)), runStatus: "running") else {
            Issue.record("a finished step with no newer model turn should still show the step")
            return
        }
    }

    @Test func aFileBeingWrittenStaysTheCurrentStepEvenWhenItSharesTheLatestSequence() {
        let records = [
            marker(1, "runtime.turn_started"),
            marker(2, "runtime.tool_call.started"),
            ExecutionRecord(id: "live:c:call", sequence: 2, itemId: "c", kind: .tool, phase: .updated, name: "write", occurredAt: Date(timeIntervalSince1970: 1_800_000_003), activity: "写 行程.pdf", activityIcon: "file-pencil"),
        ]
        guard case let .working(current, _) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected working")
            return
        }
        #expect(current.title == "写 行程.pdf")
    }

    @Test func showsOnlyTheLatestStepAndKeepsTheModelsSentenceAndIcon() {
        let records = [
            record(1, "a", .started, at: 0, activity: "正在看日历", icon: "calendar"),
            record(2, "a", .completed, at: 1),
            record(3, "b", .started, at: 2, activity: "正在查周五早上的新干线", icon: "train"),
        ]
        guard case let .working(current, setback) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected working")
            return
        }
        #expect(current.title == "正在查周五早上的新干线")
        #expect(current.icon == .train)
        #expect(setback == nil)
    }

    @Test func aFailedStepStaysAboveTheNextOne() {
        let records = [
            record(1, "a", .started, at: 0),
            record(2, "a", .failed, at: 1, activity: "时刻表没打开，换个地方查"),
            record(3, "b", .started, at: 2),
        ]
        guard case let .working(current, setback) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected working")
            return
        }
        #expect(current.id == "b")
        #expect(setback?.title == "时刻表没打开，换个地方查")
    }

    @Test func iconsOutsideTheTableOrOutcomeIconsFallBackToAPlainDotNeverAPuzzle() {
        #expect(ProcessIcon.chosen("rocket") == .point)
        #expect(ProcessIcon.chosen(nil) == .point)
        #expect(ProcessIcon.chosen("check") == .point)
        #expect(ProcessIcon.chosen("hand-stop") == .point)
        #expect(ProcessIcon.chosen("puzzle") == .point)
        #expect(ProcessIcon.chosen("world-search") == .worldSearch)
        #expect(ProcessIcon.chosen("file-pencil") == .filePencil)
        #expect(ProcessIcon.allCases.count == 41)
    }

    @Test func aFileBeingWrittenShowsTheBytesWrittenSoFarAndDropsThemOnceTheCallIsMade() throws {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let writing = try decoder.decode([ExecutionRecord].self, from: Data(#"""
        [{"id":"r0","sequence":1,"itemId":"run","kind":"status","phase":"started","name":"runtime.started","text":"","occurredAt":"2026-12-07T00:00:00Z"},
         {"id":"live:c:call","sequence":4,"itemId":"c","kind":"tool","phase":"updated","name":"write","text":"","input":"{\n  \"path\": \"trips/广西 7 日行程.pdf\"\n}","activity":"写 广西 7 日行程.pdf","activityIcon":"file-pencil","occurredAt":"2026-12-07T00:01:00Z"},
         {"id":"live:c:writing","sequence":4,"itemId":"c","kind":"status","phase":"updated","name":"runtime.tool_call.writing","text":"12800","occurredAt":"2026-12-07T00:01:00Z"}]
        """#.utf8))
        guard case let .working(current, _) = ProcessLine.make(records: writing, runStatus: "running") else {
            Issue.record("expected working")
            return
        }
        #expect(current.title == "写 广西 7 日行程.pdf")
        #expect(current.icon == .filePencil)
        #expect(current.writtenBytes == 12800)
        #expect(current.writingFile == "广西 7 日行程.pdf")
        #expect(ProcessLine.startedAt(records: writing) == ISO8601DateFormatter().date(from: "2026-12-07T00:00:00Z"))
        let grown = writing.dropLast() + [try decoder.decode(ExecutionRecord.self, from: Data(#"{"id":"live:c:writing","sequence":4,"itemId":"c","kind":"status","phase":"updated","name":"runtime.tool_call.writing","text":"40960","occurredAt":"2026-12-07T00:01:05Z"}"#.utf8))]
        #expect(ProcessLine.steps(from: Array(grown)).last?.writtenBytes == 40960)
        let called = writing + [try decoder.decode(ExecutionRecord.self, from: Data(#"{"id":"r5","sequence":5,"itemId":"c","kind":"tool","phase":"started","name":"write","text":"","occurredAt":"2026-12-07T00:02:00Z"}"#.utf8))]
        #expect(ProcessLine.steps(from: called).last?.writtenBytes == nil)
        #expect(ProcessLine.steps(from: called).last?.writingFile == nil)
    }

    @Test func emptyValuesOnLaterRecordsDoNotEraseTheSentence() {
        let steps = ProcessLine.steps(from: [
            record(1, "a", .started, at: 0, activity: "正在上网查时刻表", icon: "world-search"),
            record(2, "a", .completed, at: 1, activity: "", icon: ""),
        ])
        #expect(steps.first?.title == "正在上网查时刻表")
        #expect(steps.first?.icon == .worldSearch)
        #expect(steps.first?.phase == .completed)
    }

    @Test func withoutASentenceTheStepNameIsShown() {
        let steps = ProcessLine.steps(from: [record(1, "a", .started, at: 0, activity: "  ")])
        #expect(steps.first?.title == "tool_a")
    }

    @Test func aRunAwaitingApprovalShowsWaitingEvenBeforeAnyRecordArrives() {
        guard case .waiting = ProcessLine.make(records: [], runStatus: "awaiting_approval") else {
            Issue.record("expected waiting")
            return
        }
        #expect(!ProcessLine.terminalRunStatuses.contains("awaiting_approval"))
    }

    @Test func waitingShowsWhileItIsTheLatestRecord() {
        let records = [record(1, "a", .started, at: 0, activity: "正在写邮件", icon: "mail"), record(2, "a", .waiting, at: 2, activity: "要给田中发邮件，等你点头", icon: "mail")]
        guard case let .waiting(step) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected waiting")
            return
        }
        #expect(step.id == "a")
        #expect(step.title == "要给田中发邮件，等你点头")
        #expect(step.icon == .mail)
    }

    @Test func aRunSuspendedForApprovalWaitsOnItsLastStep() {
        let records = [record(1, "a", .started, at: 0, activity: "要给田中发邮件", icon: "mail"), record(2, "run", .waiting, at: 1, kind: .status)]
        guard case let .waiting(step) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected waiting")
            return
        }
        #expect(step.id == "a")
        #expect(step.phase == .waiting)
    }

    @Test func aRunSuspendedBeforeAnyStepStillWaits() {
        let records = [record(1, "run", .started, at: 0, kind: .status), record(2, "run", .waiting, at: 1, kind: .status)]
        guard case let .waiting(step) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected waiting")
            return
        }
        #expect(step.title == "")
        #expect(step.phase == .waiting)
    }

    @Test func aWaitingMessageRecordIsNotAnApproval() {
        let records = [record(1, "a", .started, at: 0, activity: "正在写邮件"), record(2, "m", .waiting, at: 1, kind: .message)]
        guard case .working = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected working")
            return
        }
    }

    @Test func aNewerRecordEndsTheWait() {
        let records = [record(1, "a", .waiting, at: 0, activity: "要给田中发邮件，等你点头", icon: "mail"), record(2, "b", .started, at: 1, activity: "正在发邮件")]
        guard case let .working(current, _) = ProcessLine.make(records: records, runStatus: "running") else {
            Issue.record("expected working")
            return
        }
        #expect(current.id == "b")
    }

    @Test func finishedRunCollapsesWithItsDuration() {
        let records = [record(1, "a", .started, at: 0), record(2, "a", .completed, at: 3), record(3, "m", .completed, at: 8, kind: .message)]
        guard case let .finished(steps, seconds) = ProcessLine.make(records: records, runStatus: "completed") else {
            Issue.record("expected finished")
            return
        }
        #expect(steps.map(\.id) == ["a"])
        #expect(seconds == 8)
        guard case .failed = ProcessLine.make(records: records, runStatus: "failed") else {
            Issue.record("expected failed")
            return
        }
        guard case .stopped = ProcessLine.make(records: records, runStatus: "cancelled") else {
            Issue.record("expected stopped")
            return
        }
    }

    @Test func executionPageDecodesServerRecords() async throws {
        let response = """
        {"type":"thread.execution_snapshot","payload":{"threadId":"t1","runId":"run1","records":[{"id":"x1","sequence":1,"itemId":"i1","kind":"tool","phase":"started","name":"web_search","text":"","input":"{}","output":"","activity":"","activityIcon":"","occurredAt":"2026-11-12T00:00:00.123Z"}],"nextSequence":null,"generatedAt":"2026-11-12T00:00:01Z"}}
        """
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(response.utf8))])
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let page = try await DeviceAPI(http: http).execution(threadId: "t1", runId: "run:0a1b", afterSequence: 4)
        #expect(page.records.first?.name == "web_search")
        #expect(page.records.first?.activityIcon == "")
        #expect(page.nextSequence == nil)
        #expect(exchange.requests.first?.url?.absoluteString == "https://himawari.example.test/api/device/v1/threads/t1/runs/run:0a1b/execution?after=4")
    }

    private func runFailure(_ sequence: Int, _ code: String, at second: TimeInterval, output: String? = nil) -> ExecutionRecord {
        ExecutionRecord(
            id: "f\(sequence)",
            sequence: sequence,
            itemId: "f\(sequence)",
            kind: .status,
            phase: .failed,
            name: RunFailure.recordName,
            text: code,
            occurredAt: Date(timeIntervalSince1970: 1_800_000_000 + second),
            output: output
        )
    }

    @Test func aFailedTurnCarriesTheServersReasonAndWhetherItWasRetried() {
        let once = ProcessLine.make(records: [runFailure(1, "PI_MODEL_UNAVAILABLE", at: 0)], runStatus: "failed")
        #expect(once == .failed(steps: [], seconds: 0, failure: RunFailure(code: "PI_MODEL_UNAVAILABLE", retried: false)))
        let twice = ProcessLine.make(
            records: [runFailure(1, "PI_MODEL_ERROR", at: 0), runFailure(2, "PI_CONTEXT_WINDOW_EXHAUSTED", at: 3)],
            runStatus: "failed"
        )
        #expect(twice == .failed(steps: [], seconds: 3, failure: RunFailure(code: "PI_CONTEXT_WINDOW_EXHAUSTED", retried: true)))
    }

    @Test func aRefusedTurnCarriesTheProviderTheServersReasonAndItsOwnWords() throws {
        let output = #"{"provider":"opencode-go","reason":"refused","httpStatus":403,"detail":"The subscription has ended.","defaultAlsoRefused":false}"#
        let refused = ProcessLine.make(records: [runFailure(1, "PI_MODEL_REFUSED", at: 0, output: output)], runStatus: "failed")
        let refusal = RunFailure.Refusal(provider: "opencode-go", reason: .refused, httpStatus: 403, detail: "The subscription has ended.", defaultAlsoRefused: false)
        #expect(refused == .failed(steps: [], seconds: 0, failure: RunFailure(code: "PI_MODEL_REFUSED", retried: false, refusal: refusal)))

        let quota = #"{"provider":"claude-2","reason":"quota_exceeded","httpStatus":400,"detail":"Your credit balance is too low to access the Anthropic API.","defaultAlsoRefused":true}"#
        let failure = try #require(RunFailure.last(in: [runFailure(1, "PI_MODEL_QUOTA_EXCEEDED", at: 0, output: quota)]))
        #expect(failure.refusal?.reason == .quotaExceeded)
        #expect(failure.refusal?.defaultAlsoRefused == true)
        #expect(failure.refusal?.link == nil)
    }

    @Test(arguments: [nil, "", "not json"] as [String?]) func aFailureWithoutProviderWordsClaimsNoRefusal(output: String?) {
        let failed = ProcessLine.make(records: [runFailure(1, "PI_MODEL_ERROR", at: 0, output: output)], runStatus: "failed")
        #expect(failed == .failed(steps: [], seconds: 0, failure: RunFailure(code: "PI_MODEL_ERROR", retried: false)))
    }

    @Test func aTurnThatRecoveredOnTheRetryShowsNoFailure() {
        let records = [runFailure(1, "PI_MODEL_ERROR", at: 0), record(2, "a", .completed, at: 1)]
        #expect(ProcessLine.make(records: records, runStatus: "completed") == .finished(steps: ProcessLine.steps(from: records), seconds: 1))
        #expect(ProcessLine.make(records: [record(1, "a", .failed, at: 0)], runStatus: "failed") == .failed(steps: ProcessLine.steps(from: [record(1, "a", .failed, at: 0)]), seconds: 0, failure: nil))
    }
}
