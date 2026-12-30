import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor PhoneServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private(set) var confirmed: [String] = []
    private var paused = false
    private var most = 1500
    private var refusing = true
    private var installed = true
    private var refusesChanges = false

    func set(installed: Bool = true, refusesChanges: Bool = false) {
        self.installed = installed
        self.refusesChanges = refusesChanges
    }

    func payloads(of type: String) -> [JSONValue?] {
        sent.filter { $0["type"] == .string(type) }.map { $0["payload"] }
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-24T00:00:30.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        return await answer(body, confirm: confirm?.reason)
    }

    private func answer(_ body: [String: JSONValue], confirm: String?) -> DeviceResponse {
        sent.append(body)
        if let confirm { confirmed.append(confirm) }
        guard installed else { return DeviceResponse(status: 501, body: Data("{}".utf8)) }
        guard case let .object(asked)? = body["payload"] else { return payload("{}") }
        switch body["type"] {
        case .string("phone.read"):
            let shops = refusing ? #"{"number":"+81335411151","shownNumber":"03-3541-1151","shop":"鮨みなと","refusedAt":"2026-12-24T03:00:00.000Z"}"# : ""
            return payload(#"{"number":"050-0000-0000","paused":\#(paused),"spentYen":11,"heldYen":0,"mostYenAMonth":\#(most),"onAir":[],"shopsRefusingAi":[\#(shops)],"generatedAt":"2026-12-24T03:00:00.000Z"}"#)
        case .string("phone.calls.read"):
            guard asked["before"] == .string("c-2") else { return payload(#"{"calls":[\#(call("c-3")),\#(call("c-2"))],"more":"c-2"}"#) }
            return payload(#"{"calls":[\#(call("c-2")),\#(call("c-1"))],"more":null}"#)
        case .string("phone.call.read"):
            return DeviceResponse(status: 404, body: Data("{}".utf8))
        case .string("phone.change"), .string("phone.limit.change"), .string("phone.shop.allow"):
            if refusesChanges { return DeviceResponse(status: 409, body: Data("{}".utf8)) }
            if let action = asked["action"] { paused = action == .string("pause") }
            if case let .number(yen)? = asked["mostYenAMonth"] { most = Int(yen) }
            if asked["number"] != nil { refusing = false }
            return DeviceResponse(status: 200, body: Data(#"{"type":"command.accepted"}"#.utf8))
        default:
            return DeviceResponse(status: 500, body: Data("{}".utf8))
        }
    }

    private func call(_ id: String) -> String {
        #"{"callId":"\#(id)","direction":"placed","shop":"鮨みなと","state":"over","at":"2026-12-24T03:00:00.000Z","result":"booked","yen":11}"#
    }

    private func payload(_ json: String) -> DeviceResponse {
        DeviceResponse(status: 200, body: Data(#"{"payload":\#(json)}"#.utf8))
    }
}

@MainActor
final class PhoneStoreTests: XCTestCase {
    private func store(_ server: PhoneServer) -> PhoneStore {
        PhoneStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
    }

    func testAServerWithoutAPhoneHidesTheEntry() async {
        let server = PhoneServer()
        await server.set(installed: false)
        let phone = store(server)
        await phone.load()
        XCTAssertEqual(phone.phase, .unsupported)
        XCTAssertNil(phone.phone)
    }

    func testTurningThePhoneOffShowsWhatTheServerAnswers() async {
        let server = PhoneServer()
        let phone = store(server)
        await phone.load()
        await phone.setPaused(true)
        XCTAssertEqual(phone.phone?.paused, true)
        await phone.setPaused(true)
        await phone.setPaused(false)
        XCTAssertEqual(phone.phone?.paused, false)
        let changes = await server.payloads(of: "phone.change")
        XCTAssertEqual(changes, [["action": "pause"], ["action": "resume"]])
        XCTAssertFalse(phone.failedChange)
    }

    func testTheLimitChangesOnlyAfterFaceIDAndTheSameLimitAsksNothing() async {
        let server = PhoneServer()
        let phone = store(server)
        await phone.load()
        let same = await phone.setMostYenAMonth(1500)
        XCTAssertTrue(same)
        let changed = await phone.setMostYenAMonth(3000)
        XCTAssertTrue(changed)
        XCTAssertEqual(phone.phone?.mostYenAMonth, 3000)
        let sent = await server.payloads(of: "phone.limit.change")
        XCTAssertEqual(sent, [["mostYenAMonth": 3000]])
        let confirmed = await server.confirmed
        XCTAssertEqual(confirmed, [M.phoneLimitReason(3000)])
    }

    func testARefusedChangeKeepsWhatItWasAndSaysSo() async {
        let server = PhoneServer()
        await server.set(refusesChanges: true)
        let phone = store(server)
        await phone.load()
        await phone.setPaused(true)
        XCTAssertEqual(phone.phone?.paused, false)
        let changed = await phone.setMostYenAMonth(3000)
        XCTAssertFalse(changed)
        XCTAssertEqual(phone.phone?.mostYenAMonth, 1500)
        XCTAssertTrue(phone.failedChange)
    }

    func testAShopThatRefusedAiCanBeCalledAgainOnceTheOwnerSaysSo() async throws {
        let server = PhoneServer()
        let phone = store(server)
        await phone.load()
        let shop = try XCTUnwrap(phone.phone?.shopsRefusingAi.first)
        await phone.allow(shop)
        XCTAssertEqual(phone.phone?.shopsRefusingAi, [])
        let sent = await server.payloads(of: "phone.shop.allow")
        XCTAssertEqual(sent, [["number": "+81335411151"]])
    }

    func testEarlierCallsAreAddedOnceBelowWhatIsShown() async {
        let phone = store(PhoneServer())
        await phone.loadCalls()
        XCTAssertEqual(phone.calls.map(\.callId), ["c-3", "c-2"])
        await phone.loadMoreCalls()
        XCTAssertEqual(phone.calls.map(\.callId), ["c-3", "c-2", "c-1"])
        XCTAssertNil(phone.more)
    }

    func testACallThatCannotBeReadSaysSo() async {
        let phone = store(PhoneServer())
        XCTAssertEqual(phone.record("c-1"), .loading)
        await phone.loadRecord("c-1")
        XCTAssertEqual(phone.record("c-1"), .failed)
    }

    func testACallThatIsNotOnTheListYetIsNotOver() async throws {
        let gateway = ManageGateway(transport: PhoneServer(), makeIdentifier: { "0123456789abcdef0123" })
        let actions = PhoneLiveActions.through(gateway) { _ in throw CancellationError() }
        let over = try await actions.isOver("c-9")
        XCTAssertFalse(over)
    }

    func testOnlyAWholeNumberUpToTheMostIsAMonthlyLimit() {
        for (typed, yen) in [("1500", 1500), ("0", 0), ("0800", 800), ("1000000", 1_000_000)] {
            XCTAssertEqual(PhoneStore.yenAMonth(typed: typed), yen, typed)
        }
        for typed in ["", "a", "1500a", "1500a0", "-1", "1.5", "1 500", "1000001", "99999999999999999999"] {
            XCTAssertNil(PhoneStore.yenAMonth(typed: typed), typed)
        }
    }
}
