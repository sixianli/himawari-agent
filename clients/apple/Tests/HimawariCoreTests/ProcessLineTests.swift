import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct ProcessLineTests {
    @Test func theServersSixLinesReadBackAndOnlyWorkingCarriesAStartTime() throws {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        func line(_ json: String) throws -> ProcessLine { try decoder.decode(ProcessLine.self, from: Data(json.utf8)) }
        #expect(try line(#"{"kind":"queued"}"#) == .queued)
        #expect(try line(#"{"kind":"waiting"}"#) == .waiting)
        #expect(try line(#"{"kind":"stopped"}"#) == .stopped)
        #expect(try line(#"{"kind":"done"}"#) == .done)
        #expect(try line(#"{"kind":"failed","reasonCode":"PI_MODEL_UNAVAILABLE","triedAgain":true}"#) == .failed(RunFailure(reasonCode: "PI_MODEL_UNAVAILABLE", triedAgain: true)))
        #expect(try line(#"{"kind":"working","doing":{"activity":"step","text":"打开 yodobashi.com","icon":"world","startedAt":"2026-12-23T06:58:00.000Z","again":true}}"#)
            == .working(.init(activity: .step, text: "打开 yodobashi.com", icon: "world", startedAt: Date(timeIntervalSince1970: 1_798_009_080), again: true)))
        #expect(throws: (any Error).self) { try line(#"{"kind":"dancing"}"#) }
    }

    @Test("ADR 0418") func aRoundReadsTheReceiptOfItsWordsAndAnOlderServerWithoutOneStillReads() throws {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        func run(_ receipt: String) throws -> ThreadRunSummary {
            try decoder.decode(ThreadRunSummary.self, from: Data(#"{"runId":"r2","revision":2,"status":"cancelled","progress":{"messageId":"m2","forMessageId":"m2","receivedAt":"2026-12-23T06:58:00.000Z","startedAt":null,"waitedForRunId":null,"inBackground":false,"line":{"kind":"done"}\#(receipt)}}"#.utf8))
        }
        #expect(try run("").progress?.line == .done)
        #expect(try run("").progress?.receipt == nil)
        #expect(try run(#","receipt":null"#).progress?.receipt == nil)
        let heard = Date(timeIntervalSince1970: 1_798_009_080)
        for (kind, read) in [("sending", RoundProgress.Receipt.Kind.sending), ("waiting_for_step", .waitingForStep), ("joined", .joined), ("job_done", .jobDone), ("separate", .separate)] {
            let receipt = try run(#","receipt":{"kind":"\#(kind)","jobRunId":"r1","jobMessageId":"m1","heardAt":"2026-12-23T06:58:00.000Z"}"#).progress?.receipt
            #expect(receipt == RoundProgress.Receipt(kind: read, jobRunId: "r1", jobMessageId: "m1", heardAt: heard))
        }
    }

    @Test func aLineSurvivesBeingKeptOnThePhone() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let lines: [ProcessLine] = [.queued, .working(.init(activity: .thinking, startedAt: now)), .waiting, .failed(RunFailure(reasonCode: "X", triedAgain: false)), .stopped, .done]
        #expect(try JSONDecoder().decode([ProcessLine].self, from: JSONEncoder().encode(lines)) == lines)
    }

    @Test func aRunKeepsTheNewerOfTwoStepsAtTheSameRevisionAndTheHigherRevisionAlwaysWins() {
        func run(_ revision: Int, _ line: ProcessLine) -> ThreadRunSummary {
            ThreadRunSummary(runId: "r", revision: revision, status: "running", progress: RoundProgress(messageId: "q", forMessageId: "q", receivedAt: Date(timeIntervalSince1970: 0), line: line))
        }
        func step(_ second: TimeInterval) -> ProcessLine { .working(.init(activity: .step, text: "\(second)", startedAt: Date(timeIntervalSince1970: second))) }
        #expect(run(2, step(10)).following(run(2, step(20))) == run(2, step(20)))
        #expect(run(2, step(20)).following(run(2, step(10))) == run(2, step(20)))
        #expect(run(3, .waiting).following(run(2, step(90))) == run(3, .waiting))
        #expect(run(2, step(90)).following(run(3, .done)) == run(3, .done))
        #expect(run(2, step(90)).following(nil) == run(2, step(90)))
    }

    @Test func aStopInTheBrowserKeepsTheStepItStoppedAtAndOneElsewhereNamesNone() {
        let looked = record(1, "a", .completed, at: 0, activity: "正在看日历", icon: "calendar")
        #expect(ProcessStep.all(in: [looked, browsing("选 12 月 29 日")]).stoppedInBrowser?.title == "选 12 月 29 日")
        #expect(ProcessStep.all(in: [browsing("写文件", tool: "write")]).stoppedInBrowser == nil)
        #expect(ProcessStep.all(in: []).stoppedInBrowser == nil)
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

    private func browsing(_ activity: String, tool: String = ProcessStep.browserToolName) -> ExecutionRecord {
        ExecutionRecord(id: "b", sequence: 2, itemId: "b", kind: .tool, phase: .started, name: tool, occurredAt: Date(timeIntervalSince1970: 1_800_000_002), activity: activity, input: #"{"action":"read"}"#)
    }

    private func owned(_ phase: ExecutionPhase, place: BrowserPlace?) -> ProcessStep? {
        let records = [
            ExecutionRecord(id: "o", sequence: 2, itemId: "o", kind: .tool, phase: phase, name: ProcessStep.browserToolName, occurredAt: Date(timeIntervalSince1970: 1_800_000_002), activity: "登上账号", input: #"{"action":"open","show":true}"#),
            ExecutionRecord(id: "t", sequence: 2, itemId: "o", kind: .status, phase: .updated, name: BrowserPlace.titleRecordName, text: "在你 Mac 上打开 a.jp", occurredAt: Date(timeIntervalSince1970: 1_800_000_002)),
        ] + [place].compactMap { $0 }.map {
            ExecutionRecord(id: "p", sequence: 3, itemId: "o", kind: .status, phase: .updated, name: $0.recordName, occurredAt: Date(timeIntervalSince1970: 1_800_000_003))
        }
        return ProcessStep.all(in: records).first
    }

    @Test func aStepOnTheOwnersMacSaysSoAndHasNoPageOnHimawarisComputer() {
        #expect(owned(.started, place: .ownerMac)?.isOnOwnerMac == true)
        #expect(owned(.started, place: .ownerMac)?.titleOnOwnerMac == "在你 Mac 上打开 a.jp")
        #expect(owned(.started, place: .ownerMac)?.hasPageOnHimawarisComputer == false)
        #expect(owned(.completed, place: .ownerMac)?.hasPageOnHimawarisComputer == false)
    }

    @Test func aStepShowsItsPageOnlyOnceItsComputerIsKnown() {
        #expect(owned(.started, place: nil)?.hasPageOnHimawarisComputer == false)
        #expect(owned(.started, place: .ownComputer)?.hasPageOnHimawarisComputer == true)
        #expect(owned(.started, place: .ownComputer)?.isOnOwnerMac == false)
        #expect(owned(.completed, place: nil)?.hasPageOnHimawarisComputer == true)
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
        let current = try #require(ProcessStep.all(in: writing).last)
        #expect(current.title == "写 广西 7 日行程.pdf")
        #expect(current.icon == .filePencil)
        #expect(current.writtenBytes == 12800)
        #expect(current.writingFile == "广西 7 日行程.pdf")
        let grown = writing.dropLast() + [try decoder.decode(ExecutionRecord.self, from: Data(#"{"id":"live:c:writing","sequence":4,"itemId":"c","kind":"status","phase":"updated","name":"runtime.tool_call.writing","text":"40960","occurredAt":"2026-12-07T00:01:05Z"}"#.utf8))]
        #expect(ProcessStep.all(in: Array(grown)).last?.writtenBytes == 40960)
        let called = writing + [try decoder.decode(ExecutionRecord.self, from: Data(#"{"id":"r5","sequence":5,"itemId":"c","kind":"tool","phase":"started","name":"write","text":"","occurredAt":"2026-12-07T00:02:00Z"}"#.utf8))]
        #expect(ProcessStep.all(in: called).last?.writtenBytes == nil)
        #expect(ProcessStep.all(in: called).last?.writingFile == nil)
    }

    @Test func emptyValuesOnLaterRecordsDoNotEraseTheSentence() {
        let steps = ProcessStep.all(in: [
            record(1, "a", .started, at: 0, activity: "正在上网查时刻表", icon: "world-search"),
            record(2, "a", .completed, at: 1, activity: "", icon: ""),
        ])
        #expect(steps.first?.title == "正在上网查时刻表")
        #expect(steps.first?.icon == .worldSearch)
        #expect(steps.first?.phase == .completed)
    }

    @Test func withoutASentenceTheToolNameIsNotPassedOffAsWhatTheStepDid() {
        let steps = ProcessStep.all(in: [record(1, "a", .started, at: 0, activity: "  ")])
        #expect(steps.first?.title == "")
        #expect(steps.first?.tool == "tool_a")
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

    private func runFailure(_ sequence: Int, output: String? = nil) -> ExecutionRecord {
        ExecutionRecord(id: "f\(sequence)", sequence: sequence, itemId: "f\(sequence)", kind: .status, phase: .failed, name: RunFailure.recordName, text: "PI_MODEL_REFUSED", occurredAt: Date(timeIntervalSince1970: 1_800_000_000), output: output)
    }

    @Test func aRefusedRoundCarriesTheProviderTheServersReasonAndItsOwnWordsFromItsLastTry() throws {
        let refused = #"{"provider":"opencode-go","reason":"refused","httpStatus":403,"detail":"The subscription has ended. See https://opencode.ai/console.","defaultAlsoRefused":false}"#
        let first = try #require(RunFailure.refusal(in: [runFailure(1, output: refused)]))
        #expect(first == RunFailure.Refusal(provider: "opencode-go", reason: .refused, httpStatus: 403, detail: "The subscription has ended. See https://opencode.ai/console.", defaultAlsoRefused: false))
        #expect(first.link != nil)

        let quota = #"{"provider":"claude-2","reason":"quota_exceeded","httpStatus":400,"detail":"Your credit balance is too low to access the Anthropic API.","defaultAlsoRefused":true}"#
        let last = try #require(RunFailure.refusal(in: [runFailure(2, output: quota), runFailure(1, output: refused)]))
        #expect(last.reason == .quotaExceeded)
        #expect(last.defaultAlsoRefused)
        #expect(last.link == nil)
        #expect(RunFailure.refusal(in: [runFailure(1, output: refused), runFailure(2)]) == nil)
    }

    @Test(arguments: [nil, "", "not json"] as [String?]) func aFailureWithoutProviderWordsClaimsNoRefusal(output: String?) {
        #expect(RunFailure.refusal(in: [runFailure(1, output: output)]) == nil)
        #expect(RunFailure.refusal(in: [record(1, "a", .failed, at: 0)]) == nil)
    }
}
