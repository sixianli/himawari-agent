import HimawariCore
import XCTest
@testable import HimawariManage

private actor AbilitiesServer: DeviceTransport {
    private(set) var chosen: [JSONValue] = []
    private(set) var confirmed = 0
    private var choice = "do"
    private var held: [CheckedContinuation<Void, Never>] = []
    private var holding = false
    private var arrived: CheckedContinuation<Void, Never>?
    private let status: Int
    private var readStatus: Int

    init(status: Int = 200, readStatus: Int = 200) {
        self.status = status
        self.readStatus = readStatus
    }

    func answerReads() { readStatus = 200 }

    func hold() { holding = true }

    func release() {
        holding = false
        held.forEach { $0.resume() }
        held = []
    }

    func waitForHeldChoice() async {
        guard held.isEmpty else { return }
        await withCheckedContinuation { arrived = $0 }
    }

    private func pass() async {
        guard holding else { return }
        await withCheckedContinuation { continuation in
            held.append(continuation)
            arrived?.resume()
            arrived = nil
        }
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        await answer(path, try JSONDecoder().decode([String: JSONValue].self, from: json), asked: confirm != nil)
    }

    private func answer(_ path: String, _ body: [String: JSONValue], asked: Bool) async -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 200, body: Data(#"{"challenge":"nonce-1"}"#.utf8))
        }
        if body["type"] == "device.ability.set", let payload = body["payload"] {
            await pass()
            if asked { confirmed += 1 }
            chosen.append(payload)
            if status == 200, case .object(let fields) = payload, case .string(let wanted)? = fields["choice"] { choice = wanted }
            return DeviceResponse(status: status, body: Data("{}".utf8))
        }
        let rows = [("mine", choice), ("other", "ask")].map { device, choice in
            #"{"abilityId":"\#(device):calendar.create","deviceId":"\#(device)","deviceName":"x","action":"calendar.create","title":{"zh-CN":"在日历里加事"},"choice":"\#(choice)","choices":["do","ask","never"],"until":null}"#
        }
        return DeviceResponse(status: readStatus, body: Data(#"{"payload":{"abilities":[\#(rows.joined(separator: ","))]}}"#.utf8))
    }
}

@MainActor
final class AbilitiesStoreTests: XCTestCase {
    private func loaded(_ server: AbilitiesServer) async throws -> (AbilitiesStore, DeviceAbility) {
        let store = AbilitiesStore(gateway: ManageGateway(transport: server)) { "mine" }
        XCTAssertNil(store.abilities)
        await store.load()
        XCTAssertEqual(store.abilities?.map(\.id), ["mine:calendar.create"])
        return (store, try XCTUnwrap(store.abilities?.first))
    }

    func testAskingFirstNeedsNoFaceIDAndLoosensOnlyWithIt() async throws {
        let server = AbilitiesServer()
        let (store, ability) = try await loaded(server)
        await store.choose(ability, .ask)
        XCTAssertEqual(store.abilities?.first?.choice, .ask)
        var confirmed = await server.confirmed
        XCTAssertEqual(confirmed, 0)
        await store.choose(try XCTUnwrap(store.abilities?.first), .act)
        XCTAssertEqual(store.abilities?.first?.choice, .act)
        confirmed = await server.confirmed
        XCTAssertEqual(confirmed, 1)
        let chosen = await server.chosen
        XCTAssertEqual(chosen, [
            ["abilityId": "mine:calendar.create", "choice": "ask"],
            ["abilityId": "mine:calendar.create", "choice": "do"],
        ])
        XCTAssertNil(store.problem)
    }

    func testAFailedReadIsSaidAndGoesAwayOnceItIsReadAgain() async {
        let server = AbilitiesServer(readStatus: 503)
        let store = AbilitiesStore(gateway: ManageGateway(transport: server)) { "mine" }
        await store.load()
        XCTAssertNil(store.abilities)
        XCTAssertEqual(store.phase, .failed)
        await server.answerReads()
        await store.tryAgain()
        XCTAssertEqual(store.abilities?.map(\.id), ["mine:calendar.create"])
        XCTAssertEqual(store.phase, .loaded)
    }

    func testARefusedChoiceKeepsTheServersAnswerAndSaysSo() async throws {
        let server = AbilitiesServer(status: 409)
        let (store, ability) = try await loaded(server)
        await store.choose(ability, .never)
        XCTAssertEqual(store.abilities?.first?.choice, .act)
        XCTAssertEqual(store.problem, DeviceActionsText.changed)
    }

    func testAChoiceTheServerCouldNotSaveIsNotCalledANetworkProblem() async throws {
        let (store, ability) = try await loaded(AbilitiesServer(status: 500))
        await store.choose(ability, .never)
        XCTAssertEqual(store.abilities?.first?.choice, .act)
        XCTAssertEqual(store.problem, DeviceActionsText.refused)
    }

    func testTheNewAnswerShowsWhileItIsBeingSentAndGoesBackOnlyWhenRefused() async throws {
        for (status, after) in [(200, DeviceAbilityChoice.never), (409, .act)] {
            let server = AbilitiesServer(status: status)
            let (store, ability) = try await loaded(server)
            await server.hold()
            let sending = Task { await store.choose(ability, .never) }
            await server.waitForHeldChoice()
            XCTAssertEqual(store.shownChoice(ability), .never, "the old answer came back while the new one was being sent")
            XCTAssertEqual(store.choosing, [ability.id: .never])
            await store.choose(ability, .ask)
            await server.release()
            await sending.value
            XCTAssertEqual(store.choosing, [:])
            XCTAssertEqual(store.abilities?.first?.choice, after)
            XCTAssertEqual(store.problem, status == 200 ? nil : DeviceActionsText.changed)
            let chosen = await server.chosen
            XCTAssertEqual(chosen.count, 1, "a second choice for the same ability was sent before the first one finished")
        }
    }

    func testChoosingTheSameAnswerSendsNothing() async throws {
        let server = AbilitiesServer()
        let (store, ability) = try await loaded(server)
        await store.choose(ability, .act)
        let chosen = await server.chosen
        XCTAssertEqual(chosen, [])
    }

    func testEveryChoiceHasItsOwnName() {
        let names = DeviceAbilityChoice.allCases.map(\.label)
        XCTAssertEqual(Set(names).count, names.count)
        XCTAssertFalse(names.contains { $0.hasPrefix("abilities.") })
    }

    func testAbilitiesShowOnTheCalendarPageOnlyOnceTheSystemAllowsCalendar() async {
        let allowed = DeviceActionsModel.demo(calendarAllowed: true)
        await allowed.refresh()
        XCTAssertEqual(allowed.usableAbilities(under: "calendar").map(\.action), ["calendar.read", "calendar.create", "calendar.update", "calendar.delete"])
        let waiting = DeviceActionsModel.demo()
        await waiting.refresh()
        XCTAssertEqual(waiting.usableAbilities(under: "calendar"), [])
        XCTAssertEqual(waiting.abilities(under: "calendar").count, 4)
    }

    func testAnAbilityTheSystemHasNoSwitchForIsListedOnItsOwn() async {
        let model = DeviceActionsModel.demo()
        await model.refresh()
        XCTAssertFalse(model.permissions.contains { $0.id == "files" })
        XCTAssertEqual(model.abilitiesWithoutPermission.map(\.action), ["files.find"])
    }
}
