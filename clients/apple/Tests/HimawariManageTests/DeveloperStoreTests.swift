import Foundation
import XCTest
@testable import HimawariManage

private actor DeveloperServer: DeviceTransport {
    private(set) var requests: [[String: JSONValue]] = []
    let status: Int

    init(status: Int) {
        self.status = status
    }

    static let home = #"""
    {"payload":{"screen":"home","target":null,"title":"开发者","range":{"from":1796223600000,"to":1796828400000},"blocks":[
     {"kind":"card","rows":[{"title":"App","titleTone":"ink","detail":null,"detailTone":"sub","value":"正常","valueTone":"sub","swatch":null,"open":{"screen":"app","target":null}}]},
     {"kind":"section","title":"要处理 1"},
     {"kind":"card","rows":[{"title":"失败","titleTone":"ink","detail":"可以避免的重算 $0.67","detailTone":"red","value":"2 / 46 轮","valueTone":"red","swatch":null,"icon":"bolt","bar":{"share":0.25,"swatch":"third"},"open":null},
                            {"title":"新的行","titleTone":"glow","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","swatch":"model","icon":"rocket","open":null}]},
     {"kind":"heatmap","cells":[]}]}}
    """#

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        return await answer(body)
    }

    private func answer(_ body: [String: JSONValue]) -> DeviceResponse {
        guard case .object(let payload)? = body["payload"] else {
            return DeviceResponse(status: 400, body: Data())
        }
        requests.append(payload)
        if status != 200 {
            return DeviceResponse(status: status, body: Data(#"{"error":{"code":"PORT_OPERATION_NOT_INSTALLED"}}"#.utf8))
        }
        return DeviceResponse(status: 200, body: Data(Self.home.utf8))
    }
}

@MainActor
final class DeveloperStoreTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_796_828_400)

    private func store(_ server: DeveloperServer) -> DeveloperStore {
        let now = now
        return DeveloperStore(
            gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }),
            now: { now })
    }

    private func page(_ screen: String, target: String? = nil, mood: DeveloperDemo.Mood = .busy) throws -> DeveloperScreen {
        struct Envelope: Decodable { let payload: DeveloperScreen }
        return try JSONDecoder().decode(Envelope.self, from: Data(DeveloperDemo.page(screen, target: target, mood: mood).utf8)).payload
    }

    private func millis(_ date: Date) -> JSONValue {
        .number((date.timeIntervalSince1970 * 1000).rounded())
    }

    func testAnOperatorInstanceShowsTheScreenTheServerBuiltAndSkipsBlocksItDoesNotKnow() async {
        let server = DeveloperServer(status: 200)
        let developer = store(server)
        await developer.load()
        XCTAssertTrue(developer.confirmed)
        guard case .loaded(let screen) = developer.phase(.home) else { return XCTFail("expected the home screen") }
        XCTAssertEqual(screen.title, "开发者")
        XCTAssertEqual(screen.blocks.count, 4)
        XCTAssertEqual(screen.blocks[1], .section("要处理 1"))
        XCTAssertEqual(screen.blocks[3], .unknown("heatmap"))
        guard case .card(let status) = screen.blocks[0], case .card(let problems) = screen.blocks[2] else {
            return XCTFail("expected two cards")
        }
        XCTAssertEqual(status.first?.open, DeveloperRoute(screen: "app"))
        XCTAssertEqual(problems.first?.valueTone, .red)
        XCTAssertEqual(problems.first?.detailTone, .red)
        XCTAssertEqual(problems.first?.knownIcon, .bolt)
        XCTAssertEqual(problems.first?.bar, DeveloperShare(swatch: "third", share: 0.25))
        XCTAssertNil(problems.first?.open)
        XCTAssertEqual(problems.last?.titleTone, .ink)
        XCTAssertNil(problems.last?.knownIcon)
        XCTAssertNil(problems.last?.bar)
        let first = await server.requests.first
        XCTAssertEqual(first, [
            "screen": .string("home"),
            "target": .null,
            "from": .null,
            "to": .null,
        ])
    }

    func testEveryPageAsksForTheRangeChosenLast() async {
        let server = DeveloperServer(status: 200)
        let developer = store(server)
        developer.choose(.hour)
        XCTAssertEqual(developer.revision, 1)
        await developer.load(DeveloperRoute(screen: "failed"))
        var last = await server.requests.last
        XCTAssertEqual(last?["screen"], .string("failed"))
        XCTAssertEqual(last?["from"], millis(now.addingTimeInterval(-3_600)))
        XCTAssertEqual(last?["to"], .null)
        let start = now.addingTimeInterval(-90_061)
        let end = now.addingTimeInterval(-61)
        developer.choose(from: end, to: start)
        XCTAssertEqual(developer.preset, .hour)
        developer.choose(from: start, to: end)
        XCTAssertEqual(developer.preset, .custom)
        XCTAssertEqual(developer.revision, 2)
        await developer.load(DeveloperRoute(screen: "run", target: "run-1"))
        last = await server.requests.last
        XCTAssertEqual(last?["target"], .string("run-1"))
        XCTAssertEqual(last?["from"], millis(start))
        XCTAssertEqual(last?["to"], millis(end))
        developer.choose(.custom)
        XCTAssertEqual(developer.revision, 2)
        developer.choose(.month)
        XCTAssertNil(developer.custom)
        XCTAssertEqual(developer.revision, 3)
    }

    func testAnInstanceWithoutTheOperationHidesTheEntry() async {
        let developer = store(DeveloperServer(status: 501))
        await developer.load()
        XCTAssertFalse(developer.confirmed)
        XCTAssertEqual(developer.phase(.home), .unsupported)
    }

    func testAServerErrorIsAFailureNotAMissingEntry() async {
        let developer = store(DeveloperServer(status: 503))
        await developer.load()
        XCTAssertFalse(developer.confirmed)
        XCTAssertEqual(developer.phase(.home), .failed)
    }

    func testAColumnChartKeepsItsBarsInOrderAndTheConclusionLeadsItsOwnCard() throws {
        let json = #"""
        {"screen":"failed","target":null,"title":"失败","range":{"from":1,"to":2},"blocks":[
         {"kind":"verdict","judgement":"bad","title":"失败了 3 轮","detail":null},
         {"kind":"columns","title":"失败了几轮","hint":"点一根柱子看是哪几轮","maximum":3,"format":"count","legend":[],"columns":[
           {"label":"5日","spoken":"12 月 5 日，失败 3 轮","segments":[{"swatch":"fail","value":3}],"faded":true,"selected":false,"open":{"screen":"failed","target":"2026-12-05"}},
           {"label":null,"spoken":"12 月 6 日，失败 0 轮","segments":[],"faded":false,"selected":true,"open":null}]},
         {"kind":"section","title":"按原因"},
         {"kind":"pairs","pairs":[{"key":"出在","value":"模型调用","valueTone":"ink"}]},
         {"kind":"picker","options":[{"label":"全部 4","selected":false,"open":{"screen":"runs","target":"all"}},
                                     {"label":"失败 3","selected":true,"open":{"screen":"runs","target":"failed"}}]}]}
        """#
        let screen = try JSONDecoder().decode(DeveloperScreen.self, from: Data(json.utf8))
        guard case .verdict(let verdict) = screen.blocks[0], case .columns(let columns) = screen.blocks[1],
              case .picker(let options) = screen.blocks[4] else {
            return XCTFail("expected a verdict, columns and a picker")
        }
        XCTAssertEqual(verdict, DeveloperVerdict(judgement: .bad, title: "失败了 3 轮", detail: nil))
        XCTAssertEqual(columns.columns.map(\.label), ["5日", nil])
        XCTAssertEqual(columns.columns.map(\.faded), [true, false])
        XCTAssertEqual(columns.columns.map(\.selected), [false, true])
        XCTAssertEqual(columns.columns.map { $0.segments.map(\.value) }, [[3], []])
        XCTAssertEqual(columns.columns[0].open, DeveloperRoute(screen: "failed", target: "2026-12-05"))
        XCTAssertEqual(options.first(where: \.selected)?.open, DeveloperRoute(screen: "runs", target: "failed"))
        let groups = DeveloperGroup.list(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [1, 1, 1, 1])
        XCTAssertEqual(groups.map(\.header), [nil, nil, "按原因", nil])
        XCTAssertEqual(DeveloperFormat.text(3, "count"), "3")
    }

    func testAJudgementTheAppDoesNotKnowIsNotShownAsGoodOrBad() throws {
        let json = #"{"judgement":"terrible","title":"新的说法","detail":null}"#
        XCTAssertEqual(try JSONDecoder().decode(DeveloperVerdict.self, from: Data(json.utf8)).judgement, .unsure)
    }

    func testAChartTimeIsWrittenInThePhonesTimeZone() throws {
        let exam: Int64 = 1_797_820_740_000
        let shanghai = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
        let tokyo = try XCTUnwrap(TimeZone(identifier: "Asia/Tokyo"))
        XCTAssertEqual(DeveloperFormat.stamp(exam, in: shanghai), "12-21 10:39")
        XCTAssertEqual(DeveloperFormat.stamp(exam, in: tokyo), "12-21 11:39")
        XCTAssertEqual(DeveloperFormat.stamp(exam), DeveloperFormat.stamp(exam, in: .current))
    }

    func testTheHomeScreenLeadsWithWhatNeedsALookAndFourTilesAndACalmOneListsNothing() async throws {
        let busy = try page("home")
        let groups = DeveloperGroup.list(busy.blocks)
        guard case .verdict(let verdict)? = groups.first?.items.first, case .tiles(let tiles)? = groups[1].items.first else {
            return XCTFail("expected a verdict with its rows, then the tiles")
        }
        XCTAssertEqual(verdict.judgement, .bad)
        XCTAssertEqual(verdict.title, "6 件要看")
        XCTAssertEqual(groups[0].items.count, 7)
        XCTAssertEqual(tiles.map(\.open.screen), ["ttft", "money", "failed", "recall"])
        XCTAssertEqual(tiles[0].chart?.target, 0.9)
        XCTAssertEqual(tiles[1].chart?.style, "columns")
        XCTAssertEqual(tiles[1].chart?.earlier, 7)
        XCTAssertEqual(tiles[3].suffix, "/ 30")
        let calm = try page("home", mood: .calm)
        guard case .verdict(let quiet) = calm.blocks[0] else { return XCTFail("expected a verdict") }
        XCTAssertEqual(quiet.judgement, .good)
        XCTAssertEqual(DeveloperGroup.list(calm.blocks).first?.items.count, 1)
    }

    func testTheSpeedScreenMarksWhichRunsUsedToolsFirst() throws {
        let screen = try page("ttft")
        guard case .scatter(let scatter) = screen.blocks[1] else { return XCTFail("expected a scatter second") }
        XCTAssertEqual(scatter.points.count, 39)
        XCTAssertEqual(scatter.thresholdMs, 10_000)
        XCTAssertTrue(scatter.points.filter { $0.ms > 10_000 }.allSatisfy(\.usedTools))
        XCTAssertTrue(scatter.points.contains { !$0.usedTools })
        XCTAssertEqual(DeveloperGroup.list(screen.blocks).map(\.header), [nil, nil, "慢的 13 轮，慢在哪", "最慢的"])
    }

    func testEveryLinkInTheDemoOpensAPageOfItsOwnAndEveryBlockIsOneTheAppShows() throws {
        for mood in [DeveloperDemo.Mood.busy, .calm] {
            var waiting = [DeveloperRoute.home]
            var opened = Set<DeveloperRoute>()
            while let route = waiting.popLast() {
                guard opened.insert(route).inserted else { continue }
                let text = DeveloperDemo.page(route.screen, target: route.target, mood: mood)
                XCTAssertEqual(try page(route.screen, target: route.target, mood: mood).screen, route.screen, "\(route)")
                let payload = try XCTUnwrap((JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])?["payload"] as? [String: Any])
                let blocks = try XCTUnwrap(payload["blocks"] as? [Any])
                XCTAssertEqual(try page(route.screen, target: route.target, mood: mood).blocks.count, blocks.count, "\(route)")
                waiting += Self.links(in: blocks)
            }
            XCTAssertGreaterThan(opened.count, 10)
        }
    }

    func testEachWaterfallRowInTheDemoRunOpensTheStepItNames() throws {
        XCTAssertEqual(try page("step", target: "run:weather|3").title, "模型 第 1 次")
        XCTAssertEqual(try page("step", target: "run:weather|4").title, "web_search")
    }

    private static func links(in value: Any) -> [DeveloperRoute] {
        if let list = value as? [Any] { return list.flatMap(links) }
        guard let object = value as? [String: Any] else { return [] }
        if let screen = object["screen"] as? String { return [DeveloperRoute(screen: screen, target: object["target"] as? String)] }
        return object.values.flatMap(links)
    }

    func testATapOnTheChartPicksTheClosestDotWithinReach() {
        let dots = [CGPoint(x: 10, y: 10), nil, CGPoint(x: 60, y: 10)]
        XCTAssertEqual(DeveloperNearest.index(of: CGPoint(x: 30, y: 10), among: dots, within: 44), 0)
        XCTAssertEqual(DeveloperNearest.index(of: CGPoint(x: 40, y: 10), among: dots, within: 44), 2)
        XCTAssertNil(DeveloperNearest.index(of: CGPoint(x: 60, y: 55), among: dots, within: 44))
        XCTAssertNil(DeveloperNearest.index(of: .zero, among: [], within: 44))
    }

    func testOnlyAnotherViewOfTheSamePageReplacesItAndAnotherRunOpensItsOwnPage() {
        let day = DeveloperRoute(screen: "money", target: "2026-12-18")
        XCTAssertTrue(day.replaces(DeveloperRoute(screen: "money")))
        XCTAssertTrue(DeveloperRoute(screen: "money").replaces(day))
        XCTAssertFalse(DeveloperRoute(screen: "cache").replaces(day))
        let run = DeveloperRoute(screen: "run", target: "run-1")
        let sent = DeveloperRoute(screen: "run", target: "run-1|sent")
        XCTAssertTrue(sent.replaces(run))
        XCTAssertTrue(DeveloperRoute(screen: "run", target: "run-1|sent|6").replaces(sent))
        XCTAssertFalse(DeveloperRoute(screen: "run", target: "run-2").replaces(run))
        XCTAssertFalse(DeveloperRoute(screen: "run", target: "run-10").replaces(run))
    }

    func testTheRangeButtonNamesTheRangeThePageReallyCovers() {
        let from: Int64 = 1_796_223_600_000
        let covering = { (seconds: Int64) in DeveloperPreset.covering(DeveloperRange(from: from, to: from + seconds * 1000)) }
        XCTAssertEqual(covering(3_600), .hour)
        XCTAssertEqual(covering(86_400), .day)
        XCTAssertEqual(covering(7 * 86_400), .week)
        XCTAssertEqual(covering(30 * 86_400), .month)
        XCTAssertEqual(covering(7 * 86_400 + 30), .week)
        XCTAssertEqual(covering(3 * 86_400), .custom)
    }

    func testALoadThatWasCalledOffLeavesTheScreenAsItWas() async {
        let server = DeveloperServer(status: 503)
        let developer = store(server)
        let load = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            await developer.load()
        }
        await load.value
        XCTAssertEqual(developer.phase(.home), .loading)
    }

    func testTheAppScreenKeepsTheAppleLineUnderItsHeadlineAndShowsEachFrameOnItsOwnLine() throws {
        let json = #"""
        {"screen":"hang","target":"h1","title":"这一次卡死","range":{"from":0,"to":86400000},"blocks":[
         {"kind":"headline","items":[{"value":"7.5 ms/s","valueTone":"red","label":"滚动掉帧 · 2026.1209.1","sub":"目标 < 5 ms/s","subTone":"sub"}]},
         {"kind":"timeline","title":null,"header":null,"from":0,"to":86400000,"points":[{"t":3600000,"v":4.6},{"t":7200000,"v":7.4},{"t":9000000,"v":null}],
          "dots":true,"minimum":0,"maximum":10,"target":5,"redBelow":null,"redAbove":5,"format":"count","deploys":[]},
         {"kind":"section","title":"卡住时主线程在做什么"},
         {"kind":"frames","frames":[{"name":"libsystem_kernel.dylib","location":null,"own":false},{"name":"BubbleLayout.place(_:)","location":"BubbleLayout.swift:88","own":true}]}]}
        """#
        let screen = try JSONDecoder().decode(DeveloperScreen.self, from: Data(json.utf8))
        guard case .timeline(let timeline) = screen.blocks[1], case .frames(let frames) = screen.blocks[3] else {
            return XCTFail("expected a timeline and frames")
        }
        XCTAssertEqual(timeline.points.map(\.v), [4.6, 7.4, nil])
        XCTAssertFalse(timeline.isRed(4.6))
        XCTAssertTrue(timeline.isRed(5))
        XCTAssertTrue(timeline.isRed(7.4))
        XCTAssertEqual(frames.map(\.own), [false, true])
        XCTAssertEqual(frames.last?.location, "BubbleLayout.swift:88")
        let groups = DeveloperGroup.list(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [2, 2])
        XCTAssertEqual(groups.map(\.header), [nil, "卡住时主线程在做什么"])
    }

    func testTheRunScreenKeepsQuestionAnswerAndTimeTogetherAndOpensEveryWaterfallRowAndContextItem() throws {
        let screen = try page("run", target: "run:weather")
        let sent = try page("run", target: "run:weather|sent")
        XCTAssertNil(screen.range)
        let groups = DeveloperGroup.list(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [1, 1, 1, 5, 7, 3])
        XCTAssertEqual(groups.map(\.header), [nil, nil, nil, nil, "瀑布图 · 点任一行看详情", "这一轮的钱花在哪"])
        guard let waterfall = screen.blocks.lazy.compactMap({ block -> DeveloperWaterfall? in
            if case .waterfall(let waterfall) = block { return waterfall }
            return nil
        }).first, let context = sent.blocks.lazy.compactMap({ block -> DeveloperContext? in
            if case .context(let context) = block { return context }
            return nil
        }).first else {
            return XCTFail("expected a waterfall and a context")
        }
        XCTAssertEqual(waterfall.rows.compactMap(\.open).map(\.screen), Array(repeating: "step", count: waterfall.rows.count))
        XCTAssertEqual(waterfall.rows.first(where: { $0.name == "web_search" })?.bars.map(\.hatched), [false, true])
        let items = context.parts.flatMap(\.items)
        XCTAssertFalse(items.isEmpty)
        XCTAssertEqual(Set(items.compactMap(\.open).map(\.screen)), ["text"])
    }

    func testToolDefinitionsKeepHowTheyLoadAndWhichCanBeLoadedAndACallWithoutThatRecordClaimsNeither() throws {
        let definitions = { (target: String?) throws -> DeveloperContextPart in
            for block in try self.page("step", target: target).blocks {
                if case .context(let context) = block, let part = context.parts.first(where: { $0.swatch == "tools" }) { return part }
            }
            throw DecodingError.valueNotFound(DeveloperContextPart.self, .init(codingPath: [], debugDescription: "no tool definitions"))
        }
        let appended = try definitions("run:tools-appended|5")
        XCTAssertEqual(appended.count, "常驻 8 个")
        XCTAssertEqual(appended.facts?.map(\.value), ["追加在末尾", "0 次"])
        XCTAssertEqual(appended.items.last?.detail, "不占上下文")
        XCTAssertEqual(appended.items.last?.items.count, 10)
        let merged = try definitions("run:tools-merged|5")
        XCTAssertEqual(merged.count, "常驻 13 个 + 这一代加载 1 个")
        XCTAssertEqual(merged.facts?.map(\.value), ["并进列表", "1 次"])
        let unrecorded = try definitions(nil)
        XCTAssertEqual(unrecorded.facts, [])
        XCTAssertNil(unrecorded.detail)
        XCTAssertEqual(unrecorded.items.compactMap(\.detail), [])
    }

    func testAMissedCallKeepsBothVersionsOfTheChangedPartTogetherAndMarksTheChangedCharactersRed() throws {
        let screen = try page("misscall")
        XCTAssertNil(screen.range)
        let groups = DeveloperGroup.list(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [4, 4, 5, 2, 1])
        XCTAssertEqual(groups.map(\.header), [nil, "上一次调用", "从哪一段开始不一样", "变了什么", nil])
        let texts = screen.blocks.compactMap { block -> DeveloperText? in
            if case .text(let text) = block { return text }
            return nil
        }
        XCTAssertEqual(texts.map(\.label), ["上一次", "这一次"])
        let marked = DeveloperTextView.marked(texts[1])
        let red = marked.runs.filter { $0.foregroundColor != nil }.map { String(marked[$0.range].characters) }
        XCTAssertEqual(red, ["2"])
    }

    func testTheMonthViewKeepsItsChartUnderItsTwoNumbers() throws {
        let screen = try page("money", target: "month")
        guard case .headline = screen.blocks[2], case .budget(let budget) = screen.blocks[3] else { return XCTFail("expected the month chart under its numbers") }
        XCTAssertEqual(budget.days, 31)
        XCTAssertEqual(budget.forecast.count, 2)
        XCTAssertEqual(DeveloperGroup.list(screen.blocks)[2].items.count, 2)
        XCTAssertEqual(DeveloperFormat.text(23_000, "tokens"), M.developerTenThousands(2))
    }

    func testTheServerScreenNamesEachMachineChartAndWritesBytesAndLoadInUnits() throws {
        let screen = try page("server")
        let charts = screen.blocks.compactMap { block -> DeveloperTimeline? in
            if case .timeline(let timeline) = block { return timeline }
            return nil
        }
        XCTAssertEqual(charts.map(\.title), ["CPU", "内存（服务进程）", "磁盘剩余", "数据库大小", "网络"])
        XCTAssertEqual(charts.first?.target, charts.first?.redAbove)
        XCTAssertTrue(charts.allSatisfy { $0.header != nil })
        XCTAssertEqual(DeveloperFormat.text(812, "permille"), "81%")
        XCTAssertEqual(DeveloperFormat.text(1_048_576, "bytes"), ByteCountFormatter.string(fromByteCount: 1_048_576, countStyle: .memory))
        XCTAssertEqual(DeveloperFormat.text(2048, "bytesPerSecond"), M.developerPerSecond(ByteCountFormatter.string(fromByteCount: 2048, countStyle: .memory)))
        let version = try page("version", target: "2026-12-21T20:00:00.000Z|r-ccccc33330000")
        XCTAssertNil(version.range)
    }

    func testTheMemoryScreenKeepsAWayBackToEachSkippedMessageAndPutsItsNoteUnderTheList() throws {
        let row = { (title: String, reveal: String) in
            #"{"title":"\#(title)","titleTone":"ink","detail":null,"detailTone":"sub","value":null,"valueTone":"sub","swatch":null,"open":null,"reveal":\#(reveal)}"#
        }
        let json = #"""
        {"screen":"memory","target":null,"title":"记忆整理","range":{"from":0,"to":86400000},"blocks":[
         {"kind":"section","title":"最近几次"},
         {"kind":"card","rows":[\#(row("12-12 03:10", "null"))]},
         {"kind":"section","title":"跳过的消息"},
         {"kind":"card","rows":[\#(row("12-10 03:12 你发的一条消息", #"{"threadId":"thread-main","messageId":"msg-3"}"#))]},
         {"kind":"text","label":null,"body":"点一条回到对话里的那句话。","style":"body"}]}
        """#
        let screen = try JSONDecoder().decode(DeveloperScreen.self, from: Data(json.utf8))
        guard case .card(let recent) = screen.blocks[1], case .card(let skipped) = screen.blocks[3] else {
            return XCTFail("expected two cards")
        }
        XCTAssertNil(recent.first?.reveal)
        XCTAssertEqual(skipped.first?.reveal, DeveloperReveal(threadId: "thread-main", messageId: "msg-3"))
        let groups = DeveloperGroup.list(screen.blocks)
        XCTAssertEqual(groups.map(\.header), ["最近几次", "跳过的消息"])
        XCTAssertEqual(groups.map(\.footer), [nil, "点一条回到对话里的那句话。"])
        let older = try JSONDecoder().decode(DeveloperRow.self, from: Data(#"{"title":"App","titleTone":"ink","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","swatch":null,"open":null}"#.utf8))
        XCTAssertNil(older.reveal)
    }
}
