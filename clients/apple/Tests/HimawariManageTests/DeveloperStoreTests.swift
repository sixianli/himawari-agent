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
     {"kind":"card","rows":[{"title":"App","titleTone":"ink","detail":null,"detailTone":"sub","value":"正常","valueTone":"sub","swatch":null,"spark":null,"open":{"screen":"app","target":null}}]},
     {"kind":"section","title":"要处理 1"},
     {"kind":"card","rows":[{"title":"失败","titleTone":"ink","detail":"可以避免的重算 $0.67","detailTone":"red","value":"2 / 46 轮","valueTone":"red","swatch":null,"spark":{"values":[0,null,1],"ticks":[0.5]},"open":null},
                            {"title":"新的行","titleTone":"glow","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","swatch":"model","spark":null,"open":null}]},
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
        XCTAssertEqual(problems.first?.spark?.values, [0, nil, 1])
        XCTAssertEqual(problems.first?.spark?.ticks, [0.5])
        XCTAssertNil(problems.first?.open)
        XCTAssertEqual(problems.last?.titleTone, .ink)
        let first = await server.requests.first
        XCTAssertEqual(first, [
            "screen": .string("home"),
            "target": .null,
            "from": millis(now.addingTimeInterval(-7 * 86_400)),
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

    func testTheFailedScreenKeepsItsHeadlineAndDailyBarsInOneCardAndOpensFilters() throws {
        let json = #"""
        {"screen":"failed","target":null,"title":"失败","range":{"from":1,"to":2},"blocks":[
         {"kind":"headline","items":[{"value":"3 轮","valueTone":"red","label":"失败 · 共 4 轮","sub":null,"subTone":"sub"}]},
         {"kind":"bars","bars":[{"label":"12-05","value":1},{"label":"12-06","value":0}],"maximum":3,"redFrom":1,"format":"count"},
         {"kind":"section","title":"按原因"},
         {"kind":"pairs","pairs":[{"key":"出在","value":"模型调用","valueTone":"ink"}]},
         {"kind":"picker","options":[{"label":"全部 4","selected":false,"open":{"screen":"runs","target":"all"}},
                                     {"label":"失败 3","selected":true,"open":{"screen":"runs","target":"failed"}}]}]}
        """#
        let screen = try JSONDecoder().decode(DeveloperScreen.self, from: Data(json.utf8))
        guard case .headline(let headline) = screen.blocks[0], case .bars(let bars) = screen.blocks[1],
              case .picker(let options) = screen.blocks[4] else {
            return XCTFail("expected a headline, bars and a picker")
        }
        XCTAssertEqual(headline.first?.value, "3 轮")
        XCTAssertEqual(headline.first?.valueTone, .red)
        XCTAssertEqual(bars.bars.map(\.value), [1, 0])
        XCTAssertEqual(bars.redFrom, 1)
        XCTAssertEqual(options.first(where: \.selected)?.open, DeveloperRoute(screen: "runs", target: "failed"))
        let groups = DeveloperBlocks.groups(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [2, 1, 1])
        XCTAssertEqual(groups.map(\.header), [nil, "按原因", nil])
        XCTAssertEqual(DeveloperFormat.text(3, "count"), "3")
    }

    func testTheFirstTextScreenKeepsTheScatterUnderItsHeadlineAndTheSplitRowsUnderTheirBars() throws {
        let row = #"{"title":"先调工具","titleTone":"ink","detail":null,"detailTone":"sub","value":"6.2s","valueTone":"ink","compare":"→ 41.5s","swatch":"tool","spark":null,"open":null}"#
        let json = #"""
        {"screen":"ttft","target":null,"title":"首字时间","range":{"from":0,"to":86400000},"blocks":[
         {"kind":"headline","items":[{"value":"20%","valueTone":"red","label":"对话里 10 秒内出第一个字","sub":null,"subTone":"sub"}]},
         {"kind":"scatter","from":0,"to":86400000,"thresholdMs":10000,"deploys":[3600000],
          "legend":[{"swatch":"tool","label":"先调工具"}],
          "points":[{"t":7200000,"ms":41500,"scale":1,"lead":"tool","parts":[{"swatch":"prep","share":0.05},{"swatch":"tool","share":0.85},{"swatch":"model","share":0.1}],"row":\#(row)}]},
         {"kind":"section","title":"慢在哪"},
         {"kind":"stack","head":null,"bars":[{"label":"全部轮次","total":"15.5s","spoken":"全部轮次平均 15.5 秒出第一个字：先调工具 6.2 秒","scale":0.3,"segments":[{"swatch":"tool","share":0.4}]}],"legend":[],"caption":null},
         {"kind":"card","rows":[\#(row),\#(row)]}]}
        """#
        let screen = try JSONDecoder().decode(DeveloperScreen.self, from: Data(json.utf8))
        guard case .scatter(let scatter) = screen.blocks[1], case .stack(let stack) = screen.blocks[3],
              case .card(let rows) = screen.blocks[4] else {
            return XCTFail("expected a scatter, a stack and a card")
        }
        XCTAssertEqual(scatter.points.first?.lead, "tool")
        XCTAssertEqual(scatter.points.first?.parts.map(\.swatch), ["prep", "tool", "model"])
        XCTAssertEqual(scatter.thresholdMs, 10_000)
        XCTAssertEqual(stack.bars.first?.total, "15.5s")
        XCTAssertEqual(stack.bars.first?.spoken, "全部轮次平均 15.5 秒出第一个字：先调工具 6.2 秒")
        XCTAssertEqual(rows.first?.compare, "→ 41.5s")
        XCTAssertEqual(rows.first?.swatch, "tool")
        let groups = DeveloperBlocks.groups(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [2, 3])
        XCTAssertEqual(groups.map(\.header), [nil, "慢在哪"])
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
        let groups = DeveloperBlocks.groups(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [2, 2])
        XCTAssertEqual(groups.map(\.header), [nil, "卡住时主线程在做什么"])
    }

    func testTheRunScreenKeepsQuestionAnswerAndTimeTogetherAndOpensEveryWaterfallRowAndContextItem() throws {
        struct Envelope: Decodable { let payload: DeveloperScreen }
        let screen = try JSONDecoder().decode(Envelope.self, from: Data(ManageDemo.developerRun.utf8)).payload
        XCTAssertNil(screen.range)
        let groups = DeveloperBlocks.groups(screen.blocks)
        XCTAssertEqual(groups.map(\.items.count), [6, 7, 3, 1])
        XCTAssertEqual(groups.map(\.header), [nil, "瀑布图 · 点任一行看详情", "这一轮的钱花在哪", "上下文占用 · 模型 第 2 次"])
        guard let waterfall = screen.blocks.lazy.compactMap({ block -> DeveloperWaterfall? in
            if case .waterfall(let waterfall) = block { return waterfall }
            return nil
        }).first, let context = screen.blocks.lazy.compactMap({ block -> DeveloperContext? in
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

    func testToolDefinitionsKeepHowTheyLoadAndWhichCanBeLoadedAndOlderScreensStillRead() throws {
        struct Envelope: Decodable { let payload: DeveloperScreen }
        let definitions = { (body: String) throws -> DeveloperContextPart in
            let screen = try JSONDecoder().decode(Envelope.self, from: Data(body.utf8)).payload
            for block in screen.blocks {
                if case .context(let context) = block, let part = context.parts.first(where: { $0.swatch == "tools" }) { return part }
            }
            throw DecodingError.valueNotFound(DeveloperContextPart.self, .init(codingPath: [], debugDescription: "no tool definitions"))
        }
        let appended = try definitions(ManageDemo.developerModelStepToolsAppended)
        XCTAssertEqual(appended.count, "常驻 8 个")
        XCTAssertEqual(appended.facts?.map(\.value), ["追加在末尾", "0 次"])
        XCTAssertEqual(appended.items.last?.note, "不占上下文")
        XCTAssertEqual(appended.items.last?.items.count, 10)
        let merged = try definitions(ManageDemo.developerModelStepToolsMerged)
        XCTAssertEqual(merged.count, "常驻 13 个 + 这一代加载 1 个")
        XCTAssertEqual(merged.facts?.map(\.value), ["并进列表", "1 次"])
        let older = try definitions(ManageDemo.developerModelStep)
        XCTAssertNil(older.facts)
        XCTAssertNil(older.note)
        XCTAssertEqual(older.items.compactMap(\.note), [])
    }

    func testAMissedCallKeepsBothVersionsOfTheChangedPartTogetherAndMarksTheChangedCharactersRed() throws {
        struct Envelope: Decodable { let payload: DeveloperScreen }
        let screen = try JSONDecoder().decode(Envelope.self, from: Data(ManageDemo.developerMissCall.utf8)).payload
        XCTAssertNil(screen.range)
        let groups = DeveloperBlocks.groups(screen.blocks)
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

    func testTheMoneyScreenKeepsTheMonthChartUnderItsTwoNumbers() throws {
        struct Envelope: Decodable { let payload: DeveloperScreen }
        let screen = try JSONDecoder().decode(Envelope.self, from: Data(ManageDemo.developerMoney.utf8)).payload
        guard case .budget(let budget) = screen.blocks[1] else { return XCTFail("expected the month chart second") }
        XCTAssertEqual(budget.days, 31)
        XCTAssertEqual(budget.forecast.count, 2)
        XCTAssertEqual(DeveloperBlocks.groups(screen.blocks).first?.items.count, 2)
        XCTAssertEqual(DeveloperFormat.text(23_000, "tokens"), M.developerTenThousands(2))
    }

    func testTheServerScreenNamesEachMachineChartAndWritesBytesAndLoadInUnits() throws {
        struct Envelope: Decodable { let payload: DeveloperScreen }
        let screen = try JSONDecoder().decode(Envelope.self, from: Data(ManageDemo.developerServer.utf8)).payload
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
        let version = try JSONDecoder().decode(Envelope.self, from: Data(ManageDemo.developerVersion.utf8)).payload
        XCTAssertNil(version.range)
    }

    func testTheMemoryScreenKeepsAWayBackToEachSkippedMessageAndPutsItsNoteUnderTheList() throws {
        let row = { (title: String, reveal: String) in
            #"{"title":"\#(title)","titleTone":"ink","detail":null,"detailTone":"sub","value":null,"valueTone":"sub","compare":null,"swatch":null,"spark":null,"open":null,"reveal":\#(reveal)}"#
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
        let groups = DeveloperBlocks.groups(screen.blocks)
        XCTAssertEqual(groups.map(\.header), ["最近几次", "跳过的消息"])
        XCTAssertEqual(groups.map(\.footer), [nil, "点一条回到对话里的那句话。"])
        let older = try JSONDecoder().decode(DeveloperRow.self, from: Data(#"{"title":"App","titleTone":"ink","detail":null,"detailTone":"sub","value":null,"valueTone":"ink","compare":null,"swatch":null,"spark":null,"open":null}"#.utf8))
        XCTAssertNil(older.reveal)
    }
}
