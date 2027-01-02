import Foundation
import Testing
@testable import HimawariCore

private final class CalendarSwitch: DevicePermission, @unchecked Sendable {
    let id: String
    let canGiveMore: Bool
    let refusable: Bool
    let outcomeIsHidden: Bool
    private let lock = NSLock()
    private var current: DevicePermissionStatus

    init(_ current: DevicePermissionStatus, id: String = "calendar", canGiveMore: Bool = false, refusable: Bool = true, outcomeIsHidden: Bool = false) {
        self.current = current
        self.id = id
        self.canGiveMore = canGiveMore
        self.refusable = refusable
        self.outcomeIsHidden = outcomeIsHidden
    }

    var name: LocalizedLine { ["zh-CN": "日历", "en": "Calendar", "ja": "カレンダー"] }
    var ask: LocalizedLine { ["zh-CN": "想看一下你的日历", "en": "Wants to look at your calendar", "ja": "カレンダーを見せてください"] }
    var settingsPath: LocalizedLine { ["zh-CN": "设置", "en": "Settings", "ja": "設定"] }
    var purpose: LocalizedLine { name }
    func set(_ status: DevicePermissionStatus) { lock.withLock { current = status } }
    func status() async -> DevicePermissionStatus { lock.withLock { current } }
    func request() async -> DevicePermissionStatus { await status() }
}

private struct Reads: DeviceActionHandler {
    let names = ["calendar.read"]
    let readOnly: Set<String> = ["calendar.read"]
    let permission: DevicePermission

    func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }
    func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject { ["events": .array([])] }
    func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}

private actor Server: DeviceActionTransport {
    private var waiting: [DeviceActionDelivery] = []
    private(set) var reports: [DeviceActionReport] = []
    private(set) var supported: [[String]] = []
    private(set) var access: [[DeviceAccess]] = []
    private var refusing: [Int] = []

    func deliver(_ delivery: DeviceActionDelivery) { waiting.append(delivery) }
    func refuseNext(_ status: Int) { refusing.append(status) }

    func claimActions() async throws -> [DeviceActionDelivery] {
        defer { waiting = [] }
        return waiting
    }

    func reopenActions() async throws -> [DeviceActionDelivery] { [] }

    func reportAction(_ report: DeviceActionReport) async throws -> DeviceActionReportReply {
        reports.append(report)
        if !refusing.isEmpty { return .refused(status: refusing.removeFirst(), code: nil) }
        return .recorded(state: report.needs == nil ? "succeeded" : "waiting_owner", replayed: false)
    }

    func reportSupportedActions(_ names: [String], access: [DeviceAccess]) async throws -> [String] {
        supported.append(names)
        self.access.append(access)
        return names
    }

    func abilities() async throws -> [DeviceAbility] { [] }
}

@Suite struct DeviceAccessTests {
    private let server = Server()

    private func delivery(_ action: String = "calendar.read", id: String = "dact_00000000000000000000000000000001", arguments: JSONObject = [:]) -> DeviceActionDelivery {
        DeviceActionDelivery(
            id: id, mode: .perform, action: action, schemaVersion: 1, arguments: arguments, ownerPresence: false, readBack: .none,
            snapshotBefore: false, reversible: true, risk: "LOW", expiresAt: DeviceActionTime.stamp(Date().addingTimeInterval(600)), detail: [:]
        )
    }

    private func asking(_ access: String) -> DeviceActionDelivery {
        delivery(DeviceAccessAction.name, arguments: ["access": .string(access)])
    }

    private func executor(_ permissions: [CalendarSwitch]) -> DeviceActionExecutor {
        DeviceActionExecutor(transport: server, journal: DeviceActionJournal(store: MemoryLocalStore()), handlers: permissions.map(Reads.init), locale: .chinese)
    }

    @Test func whatIsNotAllowedYetIsStillSaidToBePossibleTogetherWithItsState() async {
        let calendar = CalendarSwitch(.notDetermined)
        let executor = executor([calendar])
        await executor.run()
        #expect(await server.supported.last == ["access.ask", "calendar.read"])
        #expect(await server.access.last == [DeviceAccess(id: "calendar", name: calendar.name, state: .notAsked)])
        calendar.set(.denied)
        await executor.run()
        #expect(await server.access.last?.map(\.state) == [.denied])
        await executor.run()
        #expect(await server.access.count == 2)
    }

    @Test func aDeviceThatLacksItDoesNotSayItCan() async {
        let executor = executor([CalendarSwitch(.unavailable)])
        await executor.run()
        #expect(await executor.supported() == [])
        #expect(await executor.access() == [])
    }

    @Test func whatCannotBeRefusedIsNotListedAndHiddenOutcomesAreUnknown() async {
        #expect(await executor([CalendarSwitch(.authorized, refusable: false)]).access() == [])
        #expect(await executor([CalendarSwitch(.authorized, outcomeIsHidden: true)]).access().map(\.state) == [.unknown])
        #expect(await executor([CalendarSwitch(.switchedOff)]).access().map(\.state) == [.off])
    }

    @Test(arguments: [DevicePermissionStatus.notDetermined, .denied, .switchedOff])
    func aMissingPermissionIsNamedAndTheSameActionIsDoneOnceItIsAllowed(_ status: DevicePermissionStatus) async {
        let calendar = CalendarSwitch(status)
        let executor = executor([calendar])
        await server.deliver(delivery())
        await executor.run()
        #expect(await server.reports.last?.outcome == .failed)
        #expect(await server.reports.last?.needs == DeviceAccessNeed(id: "calendar", name: calendar.name, ask: calendar.ask))
        calendar.set(.authorized)
        await server.deliver(delivery())
        await executor.run()
        #expect(await server.reports.map(\.outcome) == [.failed, .succeeded])
        #expect(await server.reports.last?.needs == nil)
    }

    @Test func anAnswerThatGotLostDoesNotAskASecondTime() async {
        let calendar = CalendarSwitch(.notDetermined)
        let executor = executor([calendar])
        await server.deliver(delivery())
        await server.refuseNext(409)
        await executor.run()
        calendar.set(.authorized)
        await server.deliver(delivery())
        await executor.run()
        #expect(await server.reports.last?.outcome == .succeeded)
    }

    @Test func aServerThatDoesNotKnowTheFieldStillGetsTheWords() async {
        let executor = executor([CalendarSwitch(.denied)])
        await server.deliver(delivery())
        await server.refuseNext(400)
        await executor.run()
        #expect(await server.reports.count == 2)
        #expect(await server.reports.last?.needs == nil)
        #expect(await server.reports.last?.reason == "系统里没允许 Himawari 使用日历，可以在设置里打开")
    }

    @Test func refusingInTheSystemWindowJustNowIsNotAskedAgainForThatAction() async {
        let executor = executor([CalendarSwitch(.denied)])
        await executor.ownerRefused("calendar")
        await server.deliver(delivery())
        await executor.run()
        #expect(await server.reports.last?.needs == nil)
        #expect(await server.reports.last?.reason == "刚才在系统的窗口里没有允许 Himawari 使用日历")
        await server.deliver(delivery(id: "dact_00000000000000000000000000000002"))
        await executor.run()
        #expect(await server.reports.last?.needs != nil)
    }

    @Test func askingForAccessNeedsItOnceAndThenSaysHowItStands() async {
        let calendar = CalendarSwitch(.notDetermined)
        let executor = executor([calendar])
        await server.deliver(asking("calendar"))
        await executor.run()
        #expect(await server.reports.last?.needs?.id == "calendar")
        calendar.set(.authorized)
        await server.deliver(asking("calendar"))
        await executor.run()
        #expect(await server.reports.last?.evidence?["done"] == .object(["access": .string("calendar"), "state": .string("allowed")]))
    }

    @Test func askingForWhatIsAlreadyAllowedOnlySaysSo() async {
        let executor = executor([CalendarSwitch(.authorized)])
        await server.deliver(asking("calendar"))
        await executor.run()
        #expect(await server.reports.map(\.outcome) == [.succeeded])
    }

    @Test func anotherFolderCanBeGivenOnTopOfTheOnesAlreadyChosen() async {
        let executor = executor([CalendarSwitch(.authorized, id: "files", canGiveMore: true)])
        await server.deliver(asking("files"))
        await executor.run()
        #expect(await server.reports.last?.needs?.id == "files")
        #expect(await executor.alreadyGivenWhenAsked("files") == true)
        await server.deliver(asking("files"))
        await executor.run()
        #expect(await server.reports.map(\.outcome) == [.failed, .succeeded])
    }

    @Test(arguments: ["contacts", "battery"])
    func askingForWhatThisDeviceDoesNotHaveIsRefused(_ access: String) async {
        let executor = executor([CalendarSwitch(.notDetermined), CalendarSwitch(.authorized, id: "battery", refusable: false)])
        await server.deliver(asking(access))
        await executor.run()
        #expect(await server.reports.last?.outcome == .failed)
        #expect(await server.reports.last?.needs == nil)
    }
}
