import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor AllowanceServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private(set) var confirmed: [String] = []
    private let refuseRevoke: Bool

    init(refuseRevoke: Bool) {
        self.refuseRevoke = refuseRevoke
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-11-12T00:00:30.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        await record(body, confirmed: confirm != nil)
        switch body["type"] {
        case .string("memory.overview.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"memories":[],"imports":[],"capturePaused":false}}"#.utf8))
        case .string("memory.rules.read"):
            return DeviceResponse(status: 200, body: Data(Self.rules.utf8))
        case .string("approval.allowance.revoke") where refuseRevoke, .string("approval.allowance.days.set") where refuseRevoke:
            return DeviceResponse(status: 409, body: Data(#"{"error":{"code":"PORT_CONFLICT"}}"#.utf8))
        default:
            return DeviceResponse(status: 200, body: Data("{}".utf8))
        }
    }

    private func record(_ body: [String: JSONValue], confirmed confirm: Bool) {
        sent.append(body)
        if confirm, case .string(let type) = body["type"] { confirmed.append(type) }
    }

    static let rules = #"""
    {"payload":{"rules":[],"allowances":[
      {"allowanceId":"allowance:a1","allowFor":"always","title":"给 田中 发邮件","operation":"mail.send","recipients":["tanaka@example.co.jp"],"threadId":null,"expiresAt":null,"createdAt":"2026-11-24T03:00:00.000Z"},
      {"allowanceId":"allowance:a2","allowFor":"days","title":"改日历里的工作日程","operation":"calendar.update","recipients":[],"threadId":null,"threadTitle":null,"expiresAt":"2026-12-02T03:00:00.000Z","createdAt":"2026-11-25T03:00:00.000Z"},
      {"allowanceId":"allowance:a3","allowFor":"this_task","title":"订酒店时付定金以外的事","operation":"browser.fill","recipients":[],"threadId":"thread:t1","threadTitle":"订酒店","expiresAt":null,"createdAt":"2026-11-25T03:00:00.000Z"},
      {"allowanceId":"allowance:a4","allowFor":"this_task","title":"回复房东","operation":"mail.send","recipients":[],"threadId":"thread:t2","threadTitle":null,"expiresAt":null,"createdAt":"2026-11-25T03:00:00.000Z"}
    ],"allowanceDays":7}}
    """#
}

@MainActor
final class AllowancesTests: XCTestCase {
    private func store(_ server: AllowanceServer) async -> MemoryStore {
        let store = MemoryStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        await store.load()
        return store
    }

    func testTheServerSendsTheAllowancesTheOwnerGave() async throws {
        let store = await store(AllowanceServer(refuseRevoke: false))
        XCTAssertEqual(store.allowances.map(\.allowanceId), ["allowance:a1", "allowance:a2", "allowance:a3", "allowance:a4"])
        XCTAssertEqual(store.allowances.map(\.title), ["给 田中 发邮件", "改日历里的工作日程", "订酒店时付定金以外的事", "回复房东"])
    }

    func testAllowancesAreGroupedByHowLongTheyLast() async throws {
        let store = await store(AllowanceServer(refuseRevoke: false))
        XCTAssertEqual(store.allowanceGroups.map(\.term), [.always, .days, .thisTask])
        XCTAssertEqual(store.allowanceGroups.map { $0.allowances.map(\.allowanceId) }, [["allowance:a1"], ["allowance:a2"], ["allowance:a3", "allowance:a4"]])
        XCTAssertEqual(store.allowanceGroups.flatMap(\.allowances).count, store.allowances.count)
    }

    func testAnAllowanceOfAnUnknownLengthIsStillListed() throws {
        let allowance = try JSONDecoder().decode(OwnerAllowance.self, from: Data(#"{"allowanceId":"a","allowFor":"this_week","title":"t","operation":"o","createdAt":"2026-11-25T03:00:00.000Z"}"#.utf8))
        XCTAssertEqual(allowance.term, .other)
        XCTAssertNil(M.allowanceTerm(allowance.term))
        XCTAssertEqual(M.allowanceLasts(allowance), "this_week")
    }

    func testEachRowSaysUntilWhenOrForWhichTaskAndFallsBackToTheDay() async throws {
        let store = await store(AllowanceServer(refuseRevoke: false))
        let notes = store.allowances.map(M.allowanceNote)
        let until = try XCTUnwrap(Timestamp.parse("2026-12-02T03:00:00.000Z").map(M.pairedDay))
        XCTAssertTrue(try XCTUnwrap(notes[1]).contains(until))
        XCTAssertEqual(notes[2], "订酒店")
        XCTAssertTrue(try XCTUnwrap(notes[3]).contains(try XCTUnwrap(M.allowanceChosenOn(store.allowances[3]))))
    }

    func testAnOlderServerWithoutAllowancesShowsNone() throws {
        let book = try JSONDecoder().decode(AllowanceBook.self, from: Data(#"{}"#.utf8))
        XCTAssertNil(book.allowances)
    }

    func testRevokingSendsTheAllowanceIdAndRemovesTheRow() async throws {
        let server = AllowanceServer(refuseRevoke: false)
        let store = await store(server)
        let first = try XCTUnwrap(store.allowances.first)
        try await store.revoke(first, reason: first.title)
        XCTAssertEqual(store.allowances.map(\.allowanceId), ["allowance:a2", "allowance:a3", "allowance:a4"])
        let command = await server.sent.first { $0["type"] == .string("approval.allowance.revoke") }
        XCTAssertEqual(command?["payload"], .object(["allowanceId": .string("allowance:a1")]))
        XCTAssertEqual(command?["risk"], .string("low"))
        let confirmed = await server.confirmed
        XCTAssertFalse(confirmed.contains("approval.allowance.revoke"))
        let sent = await server.sent
        XCTAssertFalse(sent.contains { $0["type"] == .string("memory.rule.respond") })
    }

    func testTheDayCountComesWithTheAllowances() async throws {
        let store = await store(AllowanceServer(refuseRevoke: false))
        XCTAssertEqual(store.allowanceDays, 7)
    }

    func testChangingTheDayCountAsksForFaceIDAndShowsTheNewNumber() async throws {
        let server = AllowanceServer(refuseRevoke: false)
        let store = await store(server)
        try await store.setAllowanceDays(14, reason: "r")
        XCTAssertEqual(store.allowanceDays, 14)
        let command = await server.sent.first { $0["type"] == .string("approval.allowance.days.set") }
        XCTAssertEqual(command?["payload"], .object(["days": .number(14)]))
        XCTAssertEqual(command?["risk"], .string("medium"))
        let confirmed = await server.confirmed
        XCTAssertTrue(confirmed.contains("approval.allowance.days.set"))
    }

    func testAFailedDayChangeKeepsTheOldNumber() async throws {
        let store = await store(AllowanceServer(refuseRevoke: true))
        do {
            try await store.setAllowanceDays(14, reason: "r")
            XCTFail("change should fail")
        } catch {}
        XCTAssertEqual(store.allowanceDays, 7)
    }

    func testADayCountOutsideTheContractIsNotSent() async throws {
        let server = AllowanceServer(refuseRevoke: false)
        let store = await store(server)
        try await store.setAllowanceDays(ClientCapabilities.allowanceDays.upperBound + 1, reason: "r")
        XCTAssertEqual(store.allowanceDays, 7)
        let sent = await server.sent
        XCTAssertFalse(sent.contains { $0["type"] == .string("approval.allowance.days.set") })
    }

    func testAFailedRevokePutsTheRowBackWhereItWas() async throws {
        let store = await store(AllowanceServer(refuseRevoke: true))
        let first = try XCTUnwrap(store.allowances.first)
        do {
            try await store.revoke(first, reason: first.title)
            XCTFail("revoke should fail")
        } catch {}
        XCTAssertEqual(store.allowances.map(\.allowanceId), ["allowance:a1", "allowance:a2", "allowance:a3", "allowance:a4"])
    }
}
