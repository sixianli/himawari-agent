import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct BackgroundWorkTests {
    private func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    private static let snapshot = """
    {"schemaVersion":"thread.v3","kind":"snapshot","type":"thread.background_work_snapshot","messageId":"m","payload":{"generatedAt":"2026-11-25T12:00:00.000Z","work":{"matters":[
      {"matter":"12 月 3 日大阪出差","subthreads":[
        {"subthreadId":"sub-a","status":"open","activity":"running","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:30:00.000Z","progress":"在比价","progressAt":"2026-11-25T11:20:00.000Z","runCount":2,"spentMicros":70000,"budgetMicros":300000,"title":"订机票",
         "runs":[{"runId":"run-1","status":"completed","startedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T10:05:00.000Z"},{"runId":"run-2","status":"running","startedAt":"2026-11-25T11:00:00.000Z","updatedAt":"2026-11-25T11:30:00.000Z"}],
         "exchanges":[{"direction":"to_subthread","kind":"brief","text":"订 3 日早上的机票","at":"2026-11-25T10:00:00.000Z"},{"direction":"to_main","kind":"result_board","text":"三班可选","at":"2026-11-25T11:10:00.000Z"}],
         "tasks":[{"number":1,"status":"completed","subject":"查航班","activeForm":null},{"number":2,"status":"in_progress","subject":"比价","activeForm":"正在比三班的价格"},{"number":3,"status":"pending","subject":"订票","activeForm":null}]},
        {"subthreadId":"sub-b","status":"open","activity":"over_budget","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:00:00.000Z","progress":null,"progressAt":null,"runCount":1,"spentMicros":500000,"budgetMicros":300000,"title":null,"runs":[],"exchanges":[],"tasks":[]}
      ]},
      {"matter":"整理发票","subthreads":[
        {"subthreadId":"sub-c","status":"returned","activity":"finished","openedAt":"2026-11-25T08:00:00.000Z","updatedAt":"2026-11-25T09:00:00.000Z","progress":null,"progressAt":null,"runCount":1,"spentMicros":3000,"budgetMicros":300000,"title":"发票","runs":[],"exchanges":[],"tasks":[]}
      ]}
    ]}}}
    """

    @Test func readsTheSnapshotThroughTheThreadGateway() async throws {
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(Self.snapshot.utf8))])
        let work = try await api(exchange).backgroundWork()
        let request = try #require(exchange.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path.hasSuffix("/gateway") == true)
        let httpBody = try #require(request.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: httpBody) as? [String: Any])
        #expect(Set(sent.keys) == ["gateway", "type", "messageId", "payload"])
        #expect(sent["gateway"] as? String == "thread-v3")
        #expect(sent["type"] as? String == "thread.background_work")
        #expect(work.matters.count == 2)
        let trip = work.matters[0]
        #expect(trip.spentMicros == 570_000)
        #expect(trip.subthreads[0].title == "订机票")
        #expect(trip.subthreads[0].tasks.count == 3)
        #expect(trip.subthreads[0].exchanges[1].kind == .resultBoard)
    }

    @Test func readsOneRoundsTaskTreeWithEveryRunOfTheRound() async throws {
        let tree = Self.snapshot
            .replacingOccurrences(of: "thread.background_work_snapshot", with: "thread.task_tree_snapshot")
            .replacingOccurrences(of: "\"payload\":{\"generatedAt\"", with: "\"payload\":{\"runId\":\"run:main:1\",\"runs\":[{\"runId\":\"run:main:1\",\"startedAt\":\"2026-11-25T10:00:00.000Z\",\"kind\":\"owner\",\"causedBy\":[]},{\"runId\":\"run:inbox:1\",\"startedAt\":\"2026-11-25T11:40:00.000Z\",\"kind\":\"follow_up\",\"causedBy\":[\"sub-a\"]}],\"generatedAt\"")
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(tree.utf8))])
        let read = try await api(exchange).taskTree(runId: "run:main:1")
        let httpBody = try #require(exchange.requests.first?.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: httpBody) as? [String: Any])
        #expect(sent["type"] as? String == "thread.task_tree")
        #expect(sent["payload"] as? [String: String] == ["runId": "run:main:1"])
        #expect(read.work.matters.map(\.matter) == ["12 月 3 日大阪出差", "整理发票"])
        #expect(read.runs.map(\.kind) == [.owner, .followUp])
        #expect(read.runs[1].causedBy == ["sub-a"])
    }

    @Test func readsWhatAnOnlineComputerWasGivenReachedAndBroughtBack() async throws {
        let body = """
        {"schemaVersion":"thread.v3","kind":"snapshot","type":"thread.online_computer_snapshot","messageId":"m","payload":{"subthreadId":"sub-a","generatedAt":"2026-11-25T12:00:00.000Z","computer":{"putAway":true,"onlyTheseSites":["library.example.jp"],"files":[{"name":"书单.xlsx","sizeBytes":12,"because":"from_online"}],"traffic":{"sites":[{"host":"library.example.jp","submitted":true,"agreed":true}],"blocked":[{"host":"x.example.com","method":null,"path":null,"reason":"SITE_NOT_ALLOWED"}],"more":false},"back":[{"path":"/srv/work/downloads/表.csv","sizeBytes":3}],"left":[{"name":"大.zip","reason":"没有存进工作目录"}]}}}
        """
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(body.utf8))])
        let computer = try await api(exchange).onlineComputer(subthreadId: "sub-a")
        let httpBody = try #require(exchange.requests.first?.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: httpBody) as? [String: Any])
        #expect(sent["type"] as? String == "thread.online_computer")
        #expect(sent["payload"] as? [String: String] == ["subthreadId": "sub-a"])
        #expect(computer == OnlineComputer(
            putAway: true,
            onlyTheseSites: ["library.example.jp"],
            files: [.init(name: "书单.xlsx", sizeBytes: 12, because: .fromOnline)],
            traffic: .init(sites: [.init(host: "library.example.jp", submitted: true, agreed: true)], blocked: [.init(host: "x.example.com", reason: .siteNotAllowed)]),
            back: [.init(path: "/srv/work/downloads/表.csv", sizeBytes: 3)],
            left: [.init(name: "大.zip", reason: "没有存进工作目录")]
        ))
    }

    @Test func readsRoundTitlesAndSubthreadCounts() async throws {
        let body = """
        {"schemaVersion":"thread.v3","kind":"snapshot","type":"thread.rounds_snapshot","messageId":"m","payload":{"generatedAt":"2026-11-25T12:00:00.000Z","rounds":[{"runId":"run-1","title":"比较难波附近三家酒店","subthreadCount":3},{"runId":"run-2","title":null,"subthreadCount":0}]}}
        """
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(body.utf8))])
        let rounds = try await api(exchange).rounds(runIds: ["run-1", "run-2"])
        let httpBody = try #require(exchange.requests.first?.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: httpBody) as? [String: Any])
        #expect(sent["type"] as? String == "thread.rounds")
        #expect(sent["payload"] as? [String: [String]] == ["runIds": ["run-1", "run-2"]])
        #expect(rounds == [
            RoundSummary(runId: "run-1", title: "比较难波附近三家酒店", subthreadCount: 3),
            RoundSummary(runId: "run-2", title: nil, subthreadCount: 0),
        ])
    }

    @Test func placesEachSubthreadUnderTheStepThatOpenedItAndNothingElse() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        func node(_ id: String, run: String, step: String?, parent: String? = nil, offset: Double = 0) -> BackgroundWork.Subthread {
            BackgroundWork.Subthread(subthreadId: id, status: .open, activity: .running, openedAt: at.addingTimeInterval(offset), updatedAt: at, budgetMicros: 1, title: id, parentSubthreadId: parent, openedByRunId: run, openedByStepId: step)
        }
        func step(_ id: String) -> ProcessStep {
            ProcessStep(id: id, title: id, icon: .bulb, phase: .completed, startedAt: at, endedAt: at)
        }
        let work = BackgroundWork(matters: [BackgroundWork.Matter(matter: "酒店", subthreads: [
            node("第二家", run: "run-1", step: "tool:open", offset: 2),
            node("第一家", run: "run-1", step: "tool:open", offset: 1),
            node("旧数据", run: "run-1", step: nil),
            node("后续开的", run: "run-2", step: "tool:later"),
            node("下一层", run: "run-sub", step: "tool:deep", parent: "第一家"),
        ])])
        let rows = StepTreeRow.rows(runId: "run-1", steps: [step("tool:search"), step("tool:open"), step("tool:answer")], work: work, under: nil)
        #expect(rows.map(\.id) == [
            "step:run-1:tool:search",
            "step:run-1:tool:open",
            "subthread:第一家",
            "subthread:第二家",
            "step:run-1:tool:answer",
            "subthread:旧数据",
        ])
        #expect(rows[3] == .subthread(work.subthread("第二家")!, last: true))
        #expect(StepTreeRow.rows(runId: "run-3", steps: [step("tool:search")], work: work, under: nil).map(\.id) == ["step:run-3:tool:search"])
        #expect(StepTreeRow.rows(runId: "run-sub", steps: [step("tool:deep")], work: work, under: "第一家").map(\.id) == ["step:run-sub:tool:deep", "subthread:下一层"])
        #expect(work.path(to: "下一层").map(\.subthreadId) == ["第一家", "下一层"])
    }

    @Test func entryCountsOpenMattersAndOverBudgetSubthreads() throws {
        let work = try decoded()
        #expect(work.showsEntry)
        #expect(work.openMatterCount == 1)
        #expect(work.overBudgetCount == 1)
        let quiet = BackgroundWork(matters: [work.matters[1]])
        #expect(!quiet.showsEntry)
        #expect(quiet.openMatterCount == 0)
        #expect(BackgroundWork(matters: []).showsEntry == false)
    }

    @Test func finishedMattersStayOnlyOnTheDayTheyFinished() throws {
        let work = try decoded()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
        let sameDay = try #require(ISO8601DateFormatter().date(from: "2026-11-25T20:00:00Z"))
        let nextDay = try #require(ISO8601DateFormatter().date(from: "2026-11-26T01:00:00Z"))
        #expect(work.visibleMatters(now: sameDay, calendar: calendar).map(\.matter) == ["12 月 3 日大阪出差", "整理发票"])
        #expect(work.visibleMatters(now: nextDay, calendar: calendar).map(\.matter) == ["12 月 3 日大阪出差"])
    }

    @Test func subthreadRowShowsTheActiveTaskAndStepOnlyWhenThereAreTasks() throws {
        let work = try decoded()
        let flights = work.matters[0].subthreads[0]
        #expect(flights.currentDoing == "正在比三班的价格")
        #expect(flights.step?.current == 2)
        #expect(flights.step?.total == 3)
        #expect(flights.tag == .working)
        let over = work.matters[0].subthreads[1]
        #expect(over.step == nil)
        #expect(over.currentDoing == nil)
        #expect(over.tag == .overBudget)
        #expect(over.nearBudget)
        #expect(!flights.nearBudget)
        #expect(work.matters[1].subthreads[0].tag == .done)
        #expect(flights.runsNewestFirst.map(\.runId) == ["run-2", "run-1"])
    }

    @Test func readsWhoStartedTheWorkAndWhyTheOwnerWasNotTold() throws {
        func row(_ id: String, _ status: String, _ extra: String) -> String {
            """
            {"subthreadId":"\(id)","status":"\(status)","activity":"finished","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:00:00.000Z","runCount":1,"spentMicros":0,"budgetMicros":1,"runs":[],"exchanges":[],"tasks":[]\(extra)}
            """
        }
        let rows = [
            row("quiet", "returned", #","startedBy":"self","own":{"basis":"来信说停电","told":false,"reason":" 没影响 "}"#),
            row("told", "returned", #","startedBy":"self","own":{"basis":"来信说改约","told":true,"reason":null}"#),
            row("undecided", "returned", #","startedBy":"self","own":{"basis":null,"told":null,"reason":null}"#),
            row("stopped", "stopped", #","startedBy":"self","own":{"basis":"来信","told":false,"reason":"不要紧"}"#),
            row("asked", "returned", #","startedBy":"owner","own":null"#),
            row("older-server", "returned", ""),
        ]
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        let read = try decoder.decode([BackgroundWork.Subthread].self, from: Data("[\(rows.joined(separator: ","))]".utf8))
        #expect(read.map(\.startedBy) == [.himawari, .himawari, .himawari, .himawari, .owner, nil])
        #expect(read.map(\.outcome) == [.keptQuiet(reason: "没影响"), .told, nil, nil, nil, nil])
        #expect(read[0].own?.basis == "来信说停电")
    }

    @Test func tagsFollowStatusBeforeActivity() {
        let now = Date()
        func sub(_ status: BackgroundWork.Subthread.Status, _ activity: BackgroundWork.Subthread.Activity) -> BackgroundWork.Subthread {
            BackgroundWork.Subthread(subthreadId: "s", status: status, activity: activity, openedAt: now, updatedAt: now, budgetMicros: 1)
        }
        #expect(sub(.stopped, .running).tag == .stopped)
        #expect(sub(.returned, .idle).tag == .done)
        #expect(sub(.open, .queued).tag == .working)
        #expect(sub(.open, .waitingAnswer).tag == .waitingAnswer)
        #expect(sub(.open, .waitingResult).tag == .waitingResult)
        #expect(sub(.open, .idle).tag == nil)
    }

    @Test func lowerSubthreadsSitUnderTheirParentAndOnlyTheTopRowCarriesTheTaskSpend() throws {
        let json = """
        {"matter":"找牙医","subthreads":[
          {"subthreadId":"a","status":"open","activity":"running","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:00:00.000Z","progress":null,"progressAt":null,"runCount":1,"spentMicros":600000,"budgetMicros":1000000,"title":"比牙医","runs":[],"exchanges":[],"tasks":[],"parentSubthreadId":null,"layer":2,"waitingApproval":true},
          {"subthreadId":"b","status":"open","activity":"running","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:00:00.000Z","progress":null,"progressAt":null,"runCount":1,"spentMicros":400000,"budgetMicros":1000000,"title":"查评价","runs":[],"exchanges":[],"tasks":[],"parentSubthreadId":"a","layer":3,"waitingApproval":true},
          {"subthreadId":"c","status":"open","activity":"queued","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:00:00.000Z","progress":null,"progressAt":null,"runCount":0,"spentMicros":0,"budgetMicros":1000000,"title":"查价格","runs":[],"exchanges":[],"tasks":[],"parentSubthreadId":"b","layer":4,"waitingApproval":false}
        ]}
        """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        let matter = try decoder.decode(BackgroundWork.Matter.self, from: Data(json.utf8))
        #expect(matter.spentMicros == 600_000)
        #expect(matter.subthreads.map { matter.depth(of: $0) } == [0, 1, 2])
        #expect(matter.subthreads.map(\.tag) == [.waitingApproval, .waitingApproval, .working])
        let old = try decoded().matters[0]
        #expect(old.subthreads.allSatisfy { $0.isTaskRoot && old.depth(of: $0) == 0 })
        #expect(old.spentMicros == 570_000)
    }

    @Test func theCapsuleShowsTheLatestRunningSubthreadInTheWordsAndIconOfItsLatestStep() throws {
        let json = """
        {"matters":[{"matter":"出差","subthreads":[
          {"subthreadId":"a","status":"open","activity":"running","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:00:00.000Z","runCount":1,"spentMicros":0,"budgetMicros":1,"runs":[],"exchanges":[],"tasks":[{"number":1,"status":"in_progress","subject":"查","activeForm":"在查"}],"doing":{"text":"在查新干线时刻","icon":"train"}},
          {"subthreadId":"b","status":"open","activity":"running","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T11:30:00.000Z","runCount":1,"spentMicros":0,"budgetMicros":1,"runs":[],"exchanges":[],"tasks":[],"waitingApproval":true,"doing":null},
          {"subthreadId":"c","status":"open","activity":"running","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T10:30:00.000Z","runCount":1,"spentMicros":0,"budgetMicros":1,"runs":[],"exchanges":[],"tasks":[],"doing":{"text":null,"icon":"not-an-icon"}},
          {"subthreadId":"d","status":"open","activity":"queued","openedAt":"2026-11-25T10:00:00.000Z","updatedAt":"2026-11-25T12:00:00.000Z","runCount":0,"spentMicros":0,"budgetMicros":1,"runs":[],"exchanges":[],"tasks":[]}
        ]}]}
        """
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        let work = try decoder.decode(BackgroundWork.self, from: Data(json.utf8))
        let now = try #require(work.workingNow)
        #expect(now.subthreadId == "a")
        #expect(now.currentDoing == "在查新干线时刻")
        #expect(now.doingIcon == .train)
        let unnamed = work.matters[0].subthreads[2]
        #expect(unnamed.doingIcon == .point)
        #expect(unnamed.currentDoing == nil)
        #expect(work.matters[0].subthreads[3].doingIcon == nil)
        #expect(BackgroundWork(matters: [.init(matter: "x", subthreads: [work.matters[0].subthreads[1], work.matters[0].subthreads[3]])]).workingNow == nil)
    }

    @Test func progressIsUsedWhenNoTaskIsInProgress() {
        let now = Date()
        let sub = BackgroundWork.Subthread(subthreadId: "s", status: .open, activity: .running, openedAt: now, updatedAt: now, progress: "  查好了  ", budgetMicros: 1, tasks: [.init(number: 1, status: .completed, subject: "查")])
        #expect(sub.currentDoing == "查好了")
        #expect(sub.step?.current == 1)
        #expect(sub.step?.total == 1)
    }

    @Test func stoppedWorkNoLongerSaysItIsDoingSomething() {
        let now = Date()
        func sub(_ status: BackgroundWork.Subthread.Status) -> BackgroundWork.Subthread {
            .init(subthreadId: "s", status: status, activity: .running, openedAt: now, updatedAt: now, budgetMicros: 1, tasks: [.init(number: 1, status: .inProgress, subject: "写信", activeForm: "正在写信")])
        }
        #expect(sub(.open).currentDoing == "正在写信")
        #expect(sub(.stopped).currentDoing == nil)
    }

    @Test func moneyIsMicroDollarsToTwoDecimals() {
        #expect(MicroDollars.dollars(500_000) == "0.50")
        #expect(MicroDollars.dollars(120_000) == "0.12")
        #expect(MicroDollars.dollars(1_234_567) == "1.23")
        #expect(MicroDollars.dollars(10_000) == "0.01")
        #expect(MicroDollars.dollars(9_999) == nil)
        #expect(MicroDollars.dollars(0) == nil)
    }

    private func decoded() throws -> BackgroundWork {
        struct Snapshot: Decodable { let work: BackgroundWork }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        return try decoder.decode(GatewayEnvelope<Snapshot>.self, from: Data(Self.snapshot.utf8)).payload.work
    }
}
