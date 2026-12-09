import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor ReportServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    var failing = false

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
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

    private func settle(_ reports: AppReporter) async {
        for _ in 0..<50 {
            await Task.yield()
            await reports.flush()
            if reports.queued.isEmpty { return }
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
}
