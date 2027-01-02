import Foundation
import Testing
@testable import HimawariCore

private actor WaitingServer: DeviceActionTransport {
    private var waiting: [DeviceActionDelivery]
    private(set) var reports: [DeviceActionReport] = []

    init(_ waiting: [DeviceActionDelivery]) {
        self.waiting = waiting
    }

    func claimActions() async throws -> [DeviceActionDelivery] {
        try Task.checkCancellation()
        defer { waiting = [] }
        return waiting
    }

    func reopenActions() async throws -> [DeviceActionDelivery] {
        try Task.checkCancellation()
        return []
    }

    func reportAction(_ report: DeviceActionReport) async throws -> DeviceActionReportReply {
        try Task.checkCancellation()
        reports.append(report)
        return .recorded(state: "succeeded", replayed: false)
    }

    func reportSupportedActions(_ names: [String], access: [DeviceAccess]) async throws -> [String] { names }

    func abilities() async throws -> [DeviceAbility] { throw CancellationError() }
}

@MainActor
@Suite struct DeviceActionRunnerTests {
    @Test func signalsThatArriveWhileAReadingIsUnderWayDoNotCutItOff() async throws {
        let now = Date()
        let server = WaitingServer([DeviceActionDelivery(
            id: "dact_00000000000000000000000000000002",
            mode: .perform,
            action: "location.current",
            schemaVersion: 1,
            arguments: [:],
            ownerPresence: false,
            readBack: .none,
            snapshotBefore: false,
            reversible: true,
            risk: "LOW",
            expiresAt: DeviceActionTime.stamp(now.addingTimeInterval(600)),
            detail: [:]
        )])
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-runner-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let journal = DeviceActionJournal(store: try FileLocalStore(directory: directory))
        let executor = DeviceActionExecutor(transport: server, journal: journal, handlers: [SlowPlace()], locale: .chinese)
        var settled = 0
        let runner = DeviceActionRunner(executor: executor) { settled += 1 }
        runner.signal()
        for _ in 0 ..< 6 {
            try await Task.sleep(for: .milliseconds(150))
            runner.signal()
        }
        for _ in 0 ..< 50 where await server.reports.isEmpty {
            try await Task.sleep(for: .milliseconds(100))
        }
        #expect(await server.reports.map(\.outcome) == [.succeeded])
        #expect(settled > 0)
    }
}
