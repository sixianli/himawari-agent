import HimawariCore
import XCTest
@testable import HimawariManage

private actor AbilitiesServer: DeviceTransport {
    private(set) var chosen: [JSONValue] = []
    private(set) var confirmed = 0
    private var choice = "do"
    private let status: Int

    init(status: Int = 200) { self.status = status }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        await answer(path, try JSONDecoder().decode([String: JSONValue].self, from: json), asked: confirm != nil)
    }

    private func answer(_ path: String, _ body: [String: JSONValue], asked: Bool) -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 200, body: Data(#"{"challenge":"nonce-1"}"#.utf8))
        }
        if body["type"] == "device.ability.set", let payload = body["payload"] {
            if asked { confirmed += 1 }
            chosen.append(payload)
            if status == 200, case .object(let fields) = payload, case .string(let wanted)? = fields["choice"] { choice = wanted }
            return DeviceResponse(status: status, body: Data("{}".utf8))
        }
        let rows = [("mine", choice), ("other", "ask")].map { device, choice in
            #"{"abilityId":"\#(device):calendar.create","deviceId":"\#(device)","deviceName":"x","action":"calendar.create","title":{"zh-CN":"在日历里加事"},"choice":"\#(choice)","choices":["do","ask","never"],"until":null}"#
        }
        return DeviceResponse(status: 200, body: Data(#"{"payload":{"abilities":[\#(rows.joined(separator: ","))]}}"#.utf8))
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

    func testARefusedChoiceKeepsTheServersAnswerAndSaysSo() async throws {
        let server = AbilitiesServer(status: 409)
        let (store, ability) = try await loaded(server)
        await store.choose(ability, .never)
        XCTAssertEqual(store.abilities?.first?.choice, .act)
        XCTAssertEqual(store.problem, DeviceActionsText.changed)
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
        XCTAssertEqual(allowed.usableAbilities(under: "calendar").map(\.action), ["calendar.create", "calendar.update", "calendar.delete"])
        let waiting = DeviceActionsModel.demo()
        await waiting.refresh()
        XCTAssertEqual(waiting.usableAbilities(under: "calendar"), [])
        XCTAssertEqual(waiting.abilities(under: "calendar").count, 3)
        XCTAssertEqual(waiting.abilitiesWithoutPermission, [])
    }
}
