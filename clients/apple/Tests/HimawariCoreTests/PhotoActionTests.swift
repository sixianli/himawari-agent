import Foundation
@testable import HimawariCore
import Testing

private final class LockedStore: LocalStore, @unchecked Sendable {
    func read(_ name: String) -> Data? { nil }
    func contains(_ name: String) -> Bool { true }
    func names() -> [String] { [] }
    func write(_ name: String, _ data: Data?) throws { throw LocalStoreError.unreadable(name) }
    func removeAll() throws {}
}

private struct PhotosAllowed: DevicePermission {
    let id = "photos"
    let name: LocalizedLine = ["zh-CN": "照片"]
    let settingsPath: LocalizedLine = [:]
    let purpose: LocalizedLine = [:]
    var ask: LocalizedLine { [:] }
    func status() async -> DevicePermissionStatus { .authorized }
    func request() async -> DevicePermissionStatus { .authorized }
}

private struct PhotoHandler: DeviceActionHandler {
    let names = ["photos.find", "calendar.create"]
    let readOnly: Set<String> = ["photos.find"]
    let permission: DevicePermission = PhotosAllowed()
    func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }
    func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject { ["found": .number(0)] }
    func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}

private actor PhotoServer: DeviceActionTransport {
    private var waiting: [DeviceActionDelivery]
    private let choice: DeviceAbilityChoice?
    private(set) var reports: [DeviceActionReport] = []

    init(_ waiting: [DeviceActionDelivery], choice: DeviceAbilityChoice?) {
        self.waiting = waiting
        self.choice = choice
    }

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

    func abilities() async throws -> [DeviceAbility] {
        guard let choice else { throw URLError(.notConnectedToInternet) }
        return [DeviceAbility(abilityId: "d:photos.find", deviceId: "d", action: "photos.find", title: [:], choice: choice, choices: [.act, .ask, .never])]
    }
}

@Suite("[PHOTOS] 手机上找照片的动作")
struct PhotoActionTests {
    private func delivery(_ action: String) -> DeviceActionDelivery {
        DeviceActionDelivery(
            id: "dact_\(action)",
            mode: .perform,
            action: action,
            schemaVersion: 1,
            arguments: [:],
            ownerPresence: false,
            readBack: .none,
            snapshotBefore: false,
            reversible: true,
            risk: "LOW",
            expiresAt: DeviceActionTime.stamp(Date().addingTimeInterval(600)),
            detail: [:]
        )
    }

    private func reported(_ actions: [String], choice: DeviceAbilityChoice?) async -> [DeviceActionReport] {
        let server = PhotoServer(actions.map(delivery), choice: choice)
        let executor = DeviceActionExecutor(transport: server, journal: DeviceActionJournal(store: LockedStore()), handlers: [PhotoHandler()], locale: .chinese)
        await executor.run()
        return await server.reports
    }

    @Test("手机锁着读不出账本时：只读的照样当场答，会改东西的不动")
    func locked() async {
        let reports = await reported(["photos.find", "calendar.create"], choice: .act)
        #expect(reports.map(\.id) == ["dact_photos.find"])
        #expect(reports.first?.outcome == .succeeded)
        #expect(reports.first?.evidence?["done"] == .object(["found": .number(0)]))
    }

    @Test("[reverse] 你选了“不许”，锁着也不许；不知道你选了什么时先不做")
    func lockedAndRefused() async {
        #expect(await reported(["photos.find"], choice: .never).map(\.outcome) == [.failed])
        #expect(await reported(["photos.find"], choice: nil).isEmpty)
    }

    @Test("锁着读不出开关时说不知道，不说成关着")
    func switches() throws {
        #expect(SenseSwitches(store: LockedStore()).isOn(.photos) == nil)
        let store = MemoryLocalStore()
        #expect(SenseSwitches(store: store).isOn(.photos) == false)
        try SenseSwitches(store: store).update(.photos) { $0.on = true }
        #expect(SenseSwitches(store: store).isOn(.photos) == true)
    }

    @Test("要找什么照抄进来；种类不认识、时间倒着写就不做")
    func question() throws {
        let zone = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let asked = try PhotoQuestion(DeviceActionArguments([
            "from": .string("2026-12-01T00:00"), "to": .string("2026-12-31T23:59"), "near": .string("京都"),
            "words": .strings(["机票"]), "scenes": .strings(["receipt"]), "kind": .string("screenshot"), "skip": .number(12),
        ]), in: zone)
        #expect(asked.from == DeviceActionTime.localDate("2026-12-01T00:00", in: zone))
        #expect(asked.to == DeviceActionTime.localDate("2027-01-01T00:00", in: zone))
        #expect(asked.near == "京都" && asked.words == ["机票"] && asked.scenes == ["receipt"])
        #expect(asked.kind == .screenshot && asked.skip == 12 && asked.looksInside)
        #expect(try !PhotoQuestion(DeviceActionArguments([:])).looksInside)
        #expect(throws: DeviceActionFailure(.badArguments)) { try PhotoQuestion(DeviceActionArguments(["kind": .string("drawing")])) }
        #expect(throws: DeviceActionFailure(.badArguments)) {
            try PhotoQuestion(DeviceActionArguments(["from": .string("2026-12-02T00:00"), "to": .string("2026-12-01T00:00")]))
        }
    }

    private func step(_ input: String, output: String? = nil, phase: ExecutionPhase = .completed, tool: String = "device_action") -> ProcessStep {
        ProcessStep(id: UUID().uuidString, title: "", icon: .world, phase: phase, startedAt: Date(), endedAt: Date(), input: input, tool: tool, output: output)
    }

    @Test("步骤页：写得出按什么找的，挑中的那格框得准，没取成的不框")
    func steps() throws {
        let found = step(
            #"{"action":"photos.find","arguments":{"words":["机票","北京"],"near":"北京","from":"2026-12-01T00:00"}}"#,
            output: #"{"done":true,"evidence":{"done":{"found":4,"photos":[{"photoId":"a"},{"photoId":"b"},{"photoId":"c"},{"photoId":"d"}]}}}"#
        )
        let search = try #require(PhotoSearchStep(found))
        #expect(search.words == ["机票", "北京"] && search.near == "北京" && search.to == nil)
        #expect(search.photoIds == ["a", "b", "c", "d"] && search.firstNumber == 1)
        #expect(PhotoSearchStep(step(#"{"action":"photos.find","arguments":{"skip":12}}"#))?.firstNumber == 13)
        #expect(PhotoSearchStep(step(#"{"action":"photos.find"}"#))?.photoIds == [])
        let round = [
            found,
            step(#"{"action":"photos.open","arguments":{"photoId":"d"}}"#),
            step(#"{"action":"photos.open","arguments":{"photoId":"b"}}"#, phase: .failed),
        ]
        let picked = search.picked(by: round)
        #expect(picked == [PhotoGrid.share(of: 3, in: 4)])
        #expect(abs(picked[0].minX - 8.0 / 1232) < 0.0001 && abs(picked[0].minY - 416.0 / 824) < 0.0001)
        #expect(PhotoSearchStep(step(#"{"action":"location.current"}"#)) == nil)
        #expect(PhotoSearchStep(step(#"{"action":"photos.find"}"#, tool: "bash")) == nil)
    }
}
