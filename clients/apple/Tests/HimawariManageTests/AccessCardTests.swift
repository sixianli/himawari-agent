import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private final class AskServer: HTTPExchange, @unchecked Sendable {
    private let lock = NSLock()
    private let access: String
    private let deviceId: String?
    private var waiting = true
    private var said: [String] = []

    init(access: String, deviceId: String?) {
        self.access = access
        self.deviceId = deviceId
    }

    var answers: [String] { lock.withLock { said } }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        switch body["type"] as? String {
        case "approval.respond":
            let answer = (body["payload"] as? [String: Any])?["decision"] as? String
            lock.withLock {
                said.append(answer ?? "?")
                waiting = false
            }
            return reply(#"{"payload":{}}"#)
        case "approval.list":
            return reply(lock.withLock { waiting } ? #"{"payload":{"itemRefs":["apr_1"],"nextCursor":null}}"# : #"{"payload":{"itemRefs":[],"nextCursor":null}}"#)
        case "approval.detail":
            let device = deviceId.map { "\"\($0)\"" } ?? "null"
            return reply("""
            {"payload":{"approvalRequestId":"apr_1","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"low",
             "recentAuthenticationRequired":false,"requestedAt":"2026-11-13T06:38:00.000Z","expiresAt":"2999-11-13T06:48:00.000Z","decidedAt":null,
             "display":{"displayTitle":"t","askedBecause":{"kind":"no_rule_allows"},"accessAsk":{"access":"\(access)","deviceId":\(device),"deviceName":"MacBook"}},
             "intent":{"capabilityRef":"device.action","operation":"run","threadId":"thr_1","runId":"run_1"}}}
            """)
        case "waiting.read": return reply(#"{"payload":{"count":1,"agents":[],"projects":[]}}"#)
        case "memory.rules.read": return reply(#"{"payload":{"allowanceDays":7}}"#)
        default: return HTTPExchangeResponse(status: 404, body: Data("{}".utf8))
        }
    }

    private func reply(_ json: String) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: 200, body: Data(json.utf8))
    }
}

private final class Switch: DevicePermission, @unchecked Sendable {
    let id: String
    let outcomeIsHidden: Bool
    let picksFolder: Bool
    private let lock = NSLock()
    private var current: DevicePermissionStatus
    private let answer: DevicePermissionStatus
    private var asked = 0
    private var changedInSettings: DevicePermissionStatus?

    init(_ current: DevicePermissionStatus, answer: DevicePermissionStatus = .authorized, id: String = "calendar", outcomeIsHidden: Bool = false, picksFolder: Bool = false) {
        self.current = current
        self.answer = answer
        self.id = id
        self.outcomeIsHidden = outcomeIsHidden
        self.picksFolder = picksFolder
    }

    var name: LocalizedLine { ["zh-CN": "日历", "en": "Calendar", "ja": "カレンダー"] }
    var ask: LocalizedLine { name }
    var settingsPath: LocalizedLine { ["zh-CN": "那里", "en": "over there", "ja": "そこ"] }
    var purpose: LocalizedLine { name }
    var timesAsked: Int { lock.withLock { asked } }

    func set(_ status: DevicePermissionStatus) { lock.withLock { current = status } }
    func changeUnseen(to status: DevicePermissionStatus) { lock.withLock { changedInSettings = status } }
    func status() async -> DevicePermissionStatus { lock.withLock { current } }
    func statusAfterSettings() async -> DevicePermissionStatus {
        lock.withLock {
            current = changedInSettings ?? current
            return current
        }
    }
    func step(from status: DevicePermissionStatus) -> DeviceAccessStep? { picksFolder ? .chooseFolder : .usual(from: status) }

    func request() async -> DevicePermissionStatus {
        lock.withLock {
            asked += 1
            if current == .notDetermined { current = answer }
            return current
        }
    }
}

private struct Reads: DeviceActionHandler {
    let names = ["calendar.read"]
    let readOnly: Set<String> = ["calendar.read"]
    let permission: DevicePermission

    func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }
    func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject { [:] }
    func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading { .unreadable }
}

private final class Folders: FolderKeeping, @unchecked Sendable {
    private let permission: Switch
    init(opening permission: Switch) { self.permission = permission }

    func chosen() async throws -> ChosenFolders { ChosenFolders() }
    func choose(_ folder: URL, named: @escaping @Sendable (ChosenFolder.Place) -> String) async throws { permission.set(.authorized) }
    func drop(_ folderId: String) async throws {}
    func setCanChange(_ canChange: Bool, of folderId: String) async throws {}
    func turn(on: Bool) async throws {}
}

@MainActor
final class AccessCardTests: XCTestCase {
    private func asked(_ permission: Switch, on deviceId: String? = "dev_phone") async throws -> (DeviceActionsModel, AskServer, PendingApproval) {
        let server = AskServer(access: permission.id, deviceId: deviceId)
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try XCTUnwrap(URL(string: "https://himawari.example.test")), deviceId: "dev_phone", deviceKey: try SoftwareKeySigner()))
        let api = DeviceAPI(http: http)
        let store = MemoryLocalStore()
        let executor = DeviceActionExecutor(transport: api, journal: DeviceActionJournal(store: store), handlers: [Reads(permission: permission)])
        let model = DeviceActionsModel(api: api, executor: executor, confirm: try SoftwareKeySigner(), store: store)
        await model.refresh()
        return (model, server, try XCTUnwrap(model.pending.first))
    }

    func testAllowingInTheSystemWindowAnswersTheCardAndLeavesOneLine() async throws {
        let permission = Switch(.notDetermined)
        let (model, server, approval) = try await asked(permission)
        XCTAssertEqual(model.accessPlace(approval), .here(.systemAsks))
        XCTAssertNil(model.accessNote(approval))
        XCTAssertEqual(server.answers, [], "looking at the card already answered it")
        await model.give(approval)
        XCTAssertEqual(permission.timesAsked, 1)
        XCTAssertEqual(server.answers, ["approved"])
        XCTAssertEqual(model.access.lines(in: "run_1").map(\.outcome), [.allowed])
        XCTAssertTrue(model.runsToShow.contains("run_1"), "the line leaves the chat together with the card")
    }

    func testRefusingInTheSystemWindowIsToldAsARefusal() async throws {
        let (model, server, approval) = try await asked(Switch(.notDetermined, answer: .denied))
        await model.give(approval)
        XCTAssertEqual(server.answers, ["denied"])
        XCTAssertEqual(model.access.lines(in: "run_1").map(\.outcome), [.refused])
    }

    func testWhatWasRefusedBeforeLeadsToSettingsAndGoesOnOnceItIsOpenThere() async throws {
        let permission = Switch(.denied)
        let (model, server, approval) = try await asked(permission)
        XCTAssertEqual(model.accessPlace(approval), .here(.settings(page: nil)))
        XCTAssertNotNil(model.accessNote(approval))
        model.leavesApp(for: approval)
        await model.refresh()
        XCTAssertEqual(server.answers, [], "coming back without changing anything answered the card")
        permission.set(.authorized)
        await model.refresh()
        XCTAssertEqual(server.answers, ["approved"])
        XCTAssertEqual(permission.timesAsked, 0)
        XCTAssertEqual(model.access.lines(in: "run_1").map(\.outcome), [.allowed])
    }

    func testWhatWasTurnedOnInSettingsIsSeenEvenWhenThisLaunchStillReadsTheOldAnswer() async throws {
        let permission = Switch(.denied)
        let (model, server, approval) = try await asked(permission)
        permission.changeUnseen(to: .authorized)
        await model.refresh()
        XCTAssertEqual(server.answers, [], "the system was asked again although nobody went to the settings from the card")
        model.leavesApp(for: approval)
        await model.refresh()
        XCTAssertEqual(server.answers, ["approved"])
    }

    func testClosingTheFolderPickerKeepsTheCardAndChoosingOneGoesOn() async throws {
        let permission = Switch(.notDetermined, id: "files", picksFolder: true)
        let (model, server, approval) = try await asked(permission)
        model.access.folders = Folders(opening: permission)
        XCTAssertEqual(model.accessPlace(approval), .here(.chooseFolder))
        model.folderNotChosen(CocoaError(.userCancelled), for: approval)
        XCTAssertEqual(server.answers, [])
        XCTAssertNil(model.notices[approval.id])
        await model.chose(URL(fileURLWithPath: "/tmp/合同"), for: approval)
        XCTAssertEqual(server.answers, ["approved"])
        XCTAssertEqual(model.access.lines(in: "run_1").map(\.name), ["合同"])
    }

    func testAnotherDevicesCardIsNeverAnsweredFromHere() async throws {
        let permission = Switch(.authorized)
        let (model, server, approval) = try await asked(permission, on: "dev_mac")
        XCTAssertEqual(model.accessPlace(approval), .onDevice("MacBook"))
        await model.refresh()
        XCTAssertEqual(server.answers, [])
        XCTAssertEqual(model.access.lines, [])
    }

    func testACardCanBeRefusedWithoutOpeningTheSystemWindowAndThenLeavesEveryPlaceThatCountsIt() async throws {
        for device in ["dev_phone", "dev_mac"] {
            let permission = Switch(.notDetermined, id: "files", picksFolder: true)
            let (model, server, approval) = try await asked(permission, on: device)
            await model.drop(approval)
            XCTAssertEqual(server.answers, ["denied"], device)
            XCTAssertEqual(permission.timesAsked, 0, "refusing the card opened the system window")
            XCTAssertEqual(model.pending, [], "the card stays after it was refused")
            await model.refresh()
            XCTAssertEqual(model.pending, [])
            XCTAssertEqual(server.answers, ["denied"])
        }
    }

    func testTurningOnWhatWasSwitchedOffHereWorksFromAnyDevice() async throws {
        let permission = Switch(.notDetermined)
        let (model, server, approval) = try await asked(permission, on: nil)
        XCTAssertEqual(model.accessPlace(approval), .anywhere)
        await model.give(approval)
        XCTAssertEqual(server.answers, ["approved"])
        XCTAssertEqual(permission.timesAsked, 0)
    }

    func testAnOutcomeTheSystemHidesIsNotCalledAllowed() async throws {
        let (model, _, approval) = try await asked(Switch(.notDetermined, outcomeIsHidden: true))
        await model.give(approval)
        XCTAssertEqual(model.access.lines(in: "run_1").map(\.outcome), [.asked])
    }
}
