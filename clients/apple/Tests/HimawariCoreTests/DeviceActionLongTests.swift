import Foundation
@testable import HimawariCore
import Testing

private struct Allowed: DevicePermission {
    let id = "phone-hand"
    let name: LocalizedLine = [:]
    let settingsPath: LocalizedLine = [:]
    let purpose: LocalizedLine = [:]
    var ask: LocalizedLine { [:] }
    func status() async -> DevicePermissionStatus { .authorized }
    func request() async -> DevicePermissionStatus { .authorized }
}

private actor Gate {
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private(set) var started = 0
    private var open = false

    func pass() async {
        started += 1
        if open { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func letThrough() {
        open = true
        for one in waiting { one.resume() }
        waiting = []
    }
}

private struct SlowErrand: DeviceActionHandler {
    let gate: Gate
    let names = ["phone_apps.look_up"]
    let readOnly: Set<String> = ["phone_apps.look_up"]
    let takesMinutes: Set<String> = ["phone_apps.look_up"]
    let permission: DevicePermission = Allowed()
    func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }
    func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        await gate.pass()
        return ["answer": .string("第六页")]
    }
    func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}

private struct QuickPlace: DeviceActionHandler {
    let names = ["location.current"]
    let readOnly: Set<String> = ["location.current"]
    let permission: DevicePermission = Allowed()
    func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }
    func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject { ["place": .string("这里")] }
    func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}

private actor QueueServer: DeviceActionTransport {
    private var waiting: [DeviceActionDelivery] = []
    private(set) var reports: [DeviceActionReport] = []

    func bring(_ deliveries: [DeviceActionDelivery]) { waiting += deliveries }

    func claimActions() async throws -> [DeviceActionDelivery] {
        defer { waiting = [] }
        return waiting
    }

    func reopenActions() async throws -> [DeviceActionDelivery] { [] }

    func reportAction(_ report: DeviceActionReport) async throws -> DeviceActionReportReply {
        reports.append(report)
        return .recorded(state: "succeeded", replayed: false)
    }

    func reportSupportedActions(_ names: [String], access: [DeviceAccess]) async throws -> [String] { names }
    func abilities() async throws -> [DeviceAbility] { [] }
}

@Suite struct DeviceActionLongTests {
    private let id = "dact_00000000000000000000000000000077"
    private let soon = Date().addingTimeInterval(900)

    private var place: DeviceActionDelivery {
        DeviceActionDelivery(
            id: "dact_00000000000000000000000000000078", mode: .perform, action: "location.current", schemaVersion: 1, arguments: [:],
            ownerPresence: false, readBack: .none, snapshotBefore: false, reversible: true, risk: "LOW",
            expiresAt: DeviceActionTime.stamp(soon), detail: [:]
        )
    }

    private func journal() throws -> DeviceActionJournal {
        DeviceActionJournal(store: try FileLocalStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("himawari-long-\(UUID().uuidString)")))
    }

    @Test func otherActionsAreAnsweredWhileAnErrandIsUnderWayAndItRunsOnce() async throws {
        let server = QueueServer()
        let gate = Gate()
        let executor = DeviceActionExecutor(transport: server, journal: try journal(), handlers: [SlowErrand(gate: gate), QuickPlace()], locale: .chinese)
        await server.bring([phoneDelivery(id: id, expires: soon), place])
        await executor.run()
        #expect(await server.reports.map(\.id) == [place.id])
        await server.bring([phoneDelivery(id: id, mode: .verify, expires: soon)])
        #expect(await executor.run() == [.underWay(id: id)])
        await gate.letThrough()
        await executor.untilNothingUnderWay()
        #expect(await gate.started == 1)
        let last = try #require(await server.reports.last)
        #expect(last.id == id && last.outcome == .succeeded && last.evidence?["done"] == .object(["answer": .string("第六页")]))
    }

    @Test func anErrandCutOffByTheAppClosingIsReportedAndNeverStartedAgain() async throws {
        let server = QueueServer()
        let kept = try journal()
        try kept.update { file in
            file.entries[id] = DeviceActionJournalEntry(id: id, action: "phone_apps.look_up", stage: .started, before: nil, made: nil, report: nil, updatedAt: Date())
        }
        let gate = Gate()
        let executor = DeviceActionExecutor(transport: server, journal: kept, handlers: [SlowErrand(gate: gate)], locale: .chinese)
        await server.bring([phoneDelivery(id: id, mode: .verify, expires: soon)])
        await executor.run()
        await executor.untilNothingUnderWay()
        #expect(await gate.started == 0)
        let report = try #require(await server.reports.first)
        #expect(report.outcome == .failed && report.reason == DeviceActionReason.cutOff.text(.chinese))
    }
}
