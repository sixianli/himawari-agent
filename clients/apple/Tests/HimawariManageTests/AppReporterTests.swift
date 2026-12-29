import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor ReportServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    var failing = false

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        try await Task.sleep(for: .milliseconds(30))
        return await receive(body)
    }

    private func receive(_ body: [String: JSONValue]) -> DeviceResponse {
        if failing { return DeviceResponse(status: 503, body: Data(#"{"error":{"code":"UNAVAILABLE"}}"#.utf8)) }
        sent.append(body)
        return DeviceResponse(status: 200, body: Data("{}".utf8))
    }

    func fail(_ value: Bool) {
        failing = value
    }
}

private final class Clock: @unchecked Sendable {
    var date = Date(timeIntervalSince1970: 1_796_803_200)
    var uptime: TimeInterval = 100
}

@MainActor
final class AppReporterTests: XCTestCase {
    private var directory: URL!

    override func setUp() async throws {
        AppLaunchClock.reset()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("app-reporter-\(UUID().uuidString)")
    }

    override func tearDown() async throws {
        AppLaunchClock.reset()
        try? FileManager.default.removeItem(at: directory)
    }

    private func reporter(_ server: ReportServer, clock: Clock, ids: [String] = ["a", "b", "c", "d"]) throws -> AppReporter {
        var remaining = ids
        return AppReporter(
            gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }),
            store: try FileLocalStore(directory: directory),
            device: AppReportDevice(platform: "ios", appVersion: "2026.1209.3", appBuild: "812", osVersion: "26.1"),
            now: { clock.date },
            uptime: { clock.uptime },
            makeIdentifier: { remaining.isEmpty ? "z" : remaining.removeFirst() }
        )
    }

    private func entries(_ sent: [[String: JSONValue]]) -> [JSONValue] {
        sent.flatMap { body -> [JSONValue] in
            guard case let .object(payload)? = body["payload"], case let .array(entries)? = payload["entries"] else { return [] }
            return entries
        }
    }


    func testFirstConnectionAfterAForegroundLaunchReportsHowLongItTookOnce() async throws {
        let server = ReportServer()
        let clock = Clock()
        AppLaunchClock.processLaunched(inForeground: true, uptime: 100)
        let reports = try reporter(server, clock: clock)

        clock.uptime = 101.25
        reports.connectionChanged(online: true, offlineShown: false)
        clock.uptime = 300
        reports.connectionChanged(online: false, offlineShown: false)
        reports.connectionChanged(online: true, offlineShown: false)
        await settle(reports)

        let sent = await server.sent
        XCTAssertEqual(sent.first?["type"], .string("app.report.submit"))
        XCTAssertEqual(entries(sent), [.object([
            "entryId": .string("launch-a"),
            "kind": .string("launch_to_usable"),
            "occurredAt": .string("2026-12-09T08:00:00.000Z"),
            "durationMs": .number(1250),
        ])])
        guard case let .object(payload)? = sent.first?["payload"] else { return XCTFail("no payload") }
        XCTAssertEqual(payload["appVersion"], .string("2026.1209.3"))
        XCTAssertEqual(payload["platform"], .string("ios"))
    }

    func testALaunchInTheBackgroundOrLeftBeforeConnectingReportsNoLaunchTime() async throws {
        let server = ReportServer()
        let clock = Clock()
        AppLaunchClock.processLaunched(inForeground: false, uptime: 100)
        let reports = try reporter(server, clock: clock)
        AppLaunchClock.sceneBecameActive(uptime: 500)
        reports.movedToBackground()

        reports.connectionChanged(online: true, offlineShown: false)
        await settle(reports)

        let delivered = await server.sent
        XCTAssertEqual(entries(delivered), [])
    }

    func testOnlyAnOutageShownToTheOwnerIsReportedWithHowLongItLasted() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)

        reports.connectionChanged(online: false, offlineShown: false)
        reports.connectionChanged(online: true, offlineShown: false)
        reports.connectionChanged(online: false, offlineShown: true)
        clock.date = clock.date.addingTimeInterval(42)
        reports.connectionChanged(online: true, offlineShown: false)
        await settle(reports)

        let delivered = await server.sent
        XCTAssertEqual(entries(delivered), [.object([
            "entryId": .string("offline-a"),
            "kind": .string("server_unreachable"),
            "occurredAt": .string("2026-12-09T08:00:00.000Z"),
            "durationMs": .number(42000),
        ])])
    }

    func testAnOutageNobodyCouldSeeIsNotReported() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)

        reports.screenChanged(onScreen: false)
        reports.connectionChanged(online: false, offlineShown: true)
        clock.date = clock.date.addingTimeInterval(900)
        reports.connectionChanged(online: true, offlineShown: false)
        await settle(reports)

        let delivered = await server.sent
        XCTAssertEqual(entries(delivered), [])
    }

    func testAnOutageIsCountedOnlyWhileItIsOnScreen() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)

        reports.connectionChanged(online: false, offlineShown: true)
        clock.date = clock.date.addingTimeInterval(5)
        reports.screenChanged(onScreen: false)
        clock.date = clock.date.addingTimeInterval(900)
        reports.screenChanged(onScreen: true)
        clock.date = clock.date.addingTimeInterval(7)
        reports.connectionChanged(online: true, offlineShown: false)
        await settle(reports)

        let delivered = await server.sent
        let lasted = entries(delivered).compactMap { entry -> JSONValue? in
            guard case let .object(fields) = entry else { return nil }
            return fields["durationMs"]
        }
        XCTAssertEqual(lasted, [.number(5000), .number(7000)])
    }

    func testEntriesThatCouldNotBeSentAreKeptAcrossRestartsAndSentLater() async throws {
        let server = ReportServer()
        await server.fail(true)
        let clock = Clock()
        let first = try reporter(server, clock: clock)
        first.connectionChanged(online: false, offlineShown: true)
        first.movedToBackground()
        await settle(first)
        XCTAssertEqual(first.queued.map(\.kind), [.serverUnreachable])

        await server.fail(false)
        let restarted = try reporter(server, clock: clock, ids: ["later"])
        XCTAssertEqual(restarted.queued.map(\.entryId), ["offline-a"])
        await restarted.flush()

        let delivered = await server.sent
        XCTAssertEqual(entries(delivered).count, 1)
        XCTAssertEqual(restarted.queued, [])
        XCTAssertEqual(try reporter(server, clock: clock).queued, [])
    }

    func testTheSameCrashDeliveredTwiceIsReportedOnce() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)
        let crash = AppDiagnosticFinding(
            kind: .crash,
            periodStart: Date(timeIntervalSince1970: 1_796_716_800),
            periodEnd: Date(timeIntervalSince1970: 1_796_803_200),
            ordinal: 0,
            durationMs: nil
        )
        await server.fail(true)
        reports.diagnosed([crash])
        await settle(reports)
        await server.fail(false)
        reports.diagnosed([crash])
        await settle(reports)

        let delivered = await server.sent
        XCTAssertEqual(entries(delivered), [.object([
            "entryId": .string("crash-1796716800-1796803200-0"),
            "kind": .string("crash"),
            "occurredAt": .string("2026-12-09T08:00:00.000Z"),
            "durationMs": .null,
        ])])
    }

    func testACrashCountsForTheBuildThatCrashedNotTheOneInstalledSince() async throws {
        let server = ReportServer()
        let clock = Clock()
        AppLaunchClock.processLaunched(inForeground: true, uptime: 100)
        let reports = try reporter(server, clock: clock)
        await server.fail(true)
        reports.connectionChanged(online: true, offlineShown: false)
        reports.diagnosed([AppDiagnosticFinding(
            kind: .crash,
            periodStart: Date(timeIntervalSince1970: 1_796_716_800),
            periodEnd: Date(timeIntervalSince1970: 1_796_803_200),
            ordinal: 0,
            durationMs: nil,
            appVersion: "2026.1208.1",
            appBuild: "809"
        )])
        await settle(reports)
        await server.fail(false)
        await settle(reports)

        let delivered = await server.sent
        let sent = submitted(delivered, "app.report.submit")
        let builds = sent.map { payload in
            [payload["appBuild"], payload["appVersion"]]
        }
        XCTAssertEqual(builds, [
            [.string("812"), .string("2026.1209.3")],
            [.string("809"), .string("2026.1208.1")],
        ])
        XCTAssertEqual(entries(delivered).count, 2)
    }

    private func settle(_ reports: AppReporter) async {
        await reports.flush()
    }

    private func submitted(_ sent: [[String: JSONValue]], _ type: String) -> [[String: JSONValue]] {
        sent.compactMap { body -> [String: JSONValue]? in
            guard body["type"] == .string(type), case let .object(payload)? = body["payload"] else { return nil }
            return payload
        }
    }

    func testScrollingMeasuredOnEachScreenIsSentWithTheBuildThatWasRunning() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)
        let start = Date(timeIntervalSince1970: 1_796_803_200)

        reports.scrolled([
            ScrollHitchSample(screen: "chat", periodStart: start, periodEnd: start.addingTimeInterval(30), scrollMs: 8000, hitchMs: 40),
            ScrollHitchSample(screen: "model", periodStart: start, periodEnd: start.addingTimeInterval(5), scrollMs: 2000, hitchMs: 0),
        ])
        await settle(reports)

        let payloads = submitted(await server.sent, "app.scroll.submit")
        XCTAssertEqual(payloads.count, 1)
        XCTAssertEqual(payloads.first?["appVersion"], .string("2026.1209.3"))
        XCTAssertEqual(payloads.first?["appBuild"], .string("812"))
        XCTAssertEqual(payloads.first?["entries"], .array([
            .object([
                "entryId": .string("scroll-a"),
                "source": .string("app"),
                "screen": .string("chat"),
                "periodStart": .string("2026-12-09T08:00:00.000Z"),
                "periodEnd": .string("2026-12-09T08:00:30.000Z"),
                "scrollMs": .number(8000),
                "hitchMs": .number(40),
                "hitchRatioMsPerS": .number(5),
            ]),
            .object([
                "entryId": .string("scroll-b"),
                "source": .string("app"),
                "screen": .string("model"),
                "periodStart": .string("2026-12-09T08:00:00.000Z"),
                "periodEnd": .string("2026-12-09T08:00:05.000Z"),
                "scrollMs": .number(2000),
                "hitchMs": .number(0),
                "hitchRatioMsPerS": .number(0),
            ]),
        ]))
    }

    func testDailyAppleFiguresFromTwoBuildsAreSentSeparatelyAndOnlyOnce() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)
        let day = Date(timeIntervalSince1970: 1_796_716_800)
        let older = try XCTUnwrap(AppReporter.scrollEntry(
            periodStart: day, periodEnd: day.addingTimeInterval(86_400), hitchRatioMsPerS: 12.34, appVersion: "2026.1208.1", appBuild: "800"
        ))
        let newer = try XCTUnwrap(AppReporter.scrollEntry(
            periodStart: day.addingTimeInterval(86_400), periodEnd: day.addingTimeInterval(172_800), hitchRatioMsPerS: 3, appVersion: "2026.1209.3", appBuild: "812"
        ))

        reports.measuredScrolling([older, newer])
        reports.measuredScrolling([older])
        await settle(reports)

        let payloads = submitted(await server.sent, "app.scroll.submit")
        XCTAssertEqual(payloads.map { $0["appBuild"] }, [.string("800"), .string("812")])
        XCTAssertEqual(payloads.first?["entries"], .array([.object([
            "entryId": .string("metrickit-1796716800-1796803200"),
            "source": .string("metrickit"),
            "screen": .null,
            "periodStart": .string("2026-12-08T08:00:00.000Z"),
            "periodEnd": .string("2026-12-09T08:00:00.000Z"),
            "scrollMs": .null,
            "hitchMs": .null,
            "hitchRatioMsPerS": .number(12.3),
        ])]))
    }

    func testAppleFiguresThatCannotBeARatioAreDropped() {
        let day = Date(timeIntervalSince1970: 1_796_716_800)
        XCTAssertNil(AppReporter.scrollEntry(periodStart: day, periodEnd: day, hitchRatioMsPerS: -1, appVersion: "1", appBuild: "1"))
        XCTAssertNil(AppReporter.scrollEntry(periodStart: day, periodEnd: day, hitchRatioMsPerS: .nan, appVersion: "1", appBuild: "1"))
        XCTAssertNil(AppReporter.scrollEntry(periodStart: day, periodEnd: day.addingTimeInterval(-1), hitchRatioMsPerS: 1, appVersion: "1", appBuild: "1"))
        XCTAssertEqual(AppReporter.scrollEntry(periodStart: day, periodEnd: day, hitchRatioMsPerS: 5000, appVersion: "1", appBuild: "1")?.hitchRatioMsPerS, 1000)
    }

    func testAppleFiguresForOnePageKeepTheBuildThatScrolledIt() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)
        let day = Date(timeIntervalSince1970: 1_796_716_800)
        func page(_ build: String, _ screen: String, ratio: Double) throws -> AppScrollEntry {
            try XCTUnwrap(AppReporter.scrollEntry(
                signpost: ScrollSignpost(appVersion: "0.1", appBuild: build, screen: screen),
                periodStart: day,
                periodEnd: day.addingTimeInterval(86_400),
                hitchRatioMsPerS: ratio,
                durations: [ScrollDurationBucket(shortestMs: 900, longestMs: 1100, count: 4)]
            ))
        }

        reports.measuredScrolling([try page("519", "chat", ratio: 2.34), try page("523", "chat", ratio: 1), try page("523", "her", ratio: 12)])
        await settle(reports)

        let payloads = submitted(await server.sent, "app.scroll.submit")
        XCTAssertEqual(payloads.map { $0["appBuild"] }, [.string("519"), .string("523")])
        XCTAssertEqual(payloads.first?["entries"], .array([.object([
            "entryId": .string("metrickit-1796716800-1796803200-519-chat"),
            "source": .string("metrickit"),
            "screen": .string("chat"),
            "periodStart": .string("2026-12-08T08:00:00.000Z"),
            "periodEnd": .string("2026-12-09T08:00:00.000Z"),
            "scrollMs": .number(4000),
            "hitchMs": .null,
            "hitchRatioMsPerS": .number(2.3),
        ])]))
    }

    func testScrollingThatCouldNotBeSentIsKeptAcrossRestartsAndSentLater() async throws {
        let server = ReportServer()
        await server.fail(true)
        let clock = Clock()
        let start = Date(timeIntervalSince1970: 1_796_803_200)
        let first = try reporter(server, clock: clock)
        first.scrolled([ScrollHitchSample(screen: "chat", periodStart: start, periodEnd: start, scrollMs: 1000, hitchMs: 100)])
        await settle(first)
        XCTAssertEqual(first.queuedScrolls.map(\.entryId), ["scroll-a"])

        await server.fail(false)
        let restarted = try reporter(server, clock: clock, ids: ["later"])
        XCTAssertEqual(restarted.queuedScrolls.map(\.entryId), ["scroll-a"])
        await restarted.flush()

        let sent = await server.sent
        XCTAssertEqual(submitted(sent, "app.scroll.submit").count, 1)
        XCTAssertEqual(restarted.queuedScrolls, [])
        XCTAssertEqual(try reporter(server, clock: clock).queuedScrolls, [])
    }

    func testAHangWithItsCallStackGoesInItsOwnSubmitAndOtherReportsStayAsTheyWere() async throws {
        let server = ReportServer()
        let clock = Clock()
        let reports = try reporter(server, clock: clock)
        let stack = #"{"callStacks":[{"threadAttributed":true}]}"#
        let hang = AppDiagnosticFinding(
            kind: .hang,
            periodStart: Date(timeIntervalSince1970: 1_796_716_800),
            periodEnd: Date(timeIntervalSince1970: 1_796_803_200),
            ordinal: 0,
            durationMs: 1800,
            callStack: nil
        )
        await server.fail(true)
        reports.connectionChanged(online: false, offlineShown: true)
        reports.connectionChanged(online: true, offlineShown: false)
        reports.diagnosed([hang])
        var withStack = hang
        withStack.callStack = stack
        reports.diagnosed([withStack])
        await settle(reports)
        await server.fail(false)
        await settle(reports)

        let sent = await server.sent
        XCTAssertEqual(submitted(sent, "app.diagnostic.submit").first?["entries"], .array([.object([
            "entryId": .string("hang-1796716800-1796803200-0"),
            "kind": .string("hang"),
            "occurredAt": .string("2026-12-09T08:00:00.000Z"),
            "durationMs": .number(1800),
            "callStack": .string(stack),
        ])]))
        XCTAssertEqual(submitted(sent, "app.report.submit").first?["entries"], .array([.object([
            "entryId": .string("offline-a"),
            "kind": .string("server_unreachable"),
            "occurredAt": .string("2026-12-09T08:00:00.000Z"),
            "durationMs": .number(0),
        ])]))
    }

    func testOnlyTheThreadMetricKitBlamedIsKeptAndAStackTooBigOrUnreadableIsLeftOut() throws {
        let tree = Data(#"{"callStackPerThread":true,"callStacks":[{"threadAttributed":false,"callStackRootFrames":[{"binaryName":"UIKitCore"}]},{"threadAttributed":true,"callStackRootFrames":[{"binaryName":"Himawari","offsetIntoBinaryTextSegment":123456}]}]}"#.utf8)

        let kept = try XCTUnwrap(AppReporter.blamedStack(tree))
        let parsed = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(kept.utf8)) as? [String: Any])
        let threads = try XCTUnwrap(parsed["callStacks"] as? [[String: Any]])
        XCTAssertEqual(threads.count, 1)
        XCTAssertEqual(threads.first?["threadAttributed"] as? Bool, true)

        let wrapped = Data(#"{"callStackTree":{"callStackPerThread":true,"callStacks":[{"threadAttributed":true,"callStackRootFrames":[{"binaryName":"Himawari"}]}]}}"#.utf8)
        let unwrapped = try XCTUnwrap(AppReporter.blamedStack(wrapped))
        let inner = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(unwrapped.utf8)) as? [String: Any])
        XCTAssertNil(inner["callStackTree"])
        XCTAssertEqual((inner["callStacks"] as? [[String: Any]])?.count, 1)

        let huge = Data(#"{"callStacks":[{"threadAttributed":true,"name":"\#(String(repeating: "x", count: AppReporter.callStackLimit))"}]}"#.utf8)
        XCTAssertNil(AppReporter.blamedStack(huge))
        XCTAssertNil(AppReporter.blamedStack(Data("not json".utf8)))
        XCTAssertNil(AppReporter.blamedStack(Data(#"{"callStacks":[]}"#.utf8)))
    }

    func testAnAppleHitchRatioIsKeptOnlyWhenItIsInMillisecondsPerSecond() {
        XCTAssertEqual(AppReporter.millisecondsPerSecond(6.2, unit: "ms per s"), 6.2)
        XCTAssertEqual(AppReporter.millisecondsPerSecond(6.2, unit: "ms/s"), 6.2)
        XCTAssertNil(AppReporter.millisecondsPerSecond(0.0062, unit: ""))
        XCTAssertNil(AppReporter.millisecondsPerSecond(6.2, unit: "s per s"))
    }
}
