import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor SkillsServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private let refusing: Bool

    init(refusing: Bool = false) {
        self.refusing = refusing
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-22T00:00:30.000Z"}"#.utf8))
        }
        return await answer(try JSONDecoder().decode([String: JSONValue].self, from: json))
    }

    private func answer(_ body: [String: JSONValue]) -> DeviceResponse {
        sent.append(body)
        let item = #""name":"expense-report","title":"做报销表","description":"d","origin":"owner","enabled":true,"broken":false,"version":1"#
        switch body["type"] {
        case .string("skills.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"skills":[{\#(item)}]}}"#.utf8))
        case .string("skills.detail.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{\#(item),"hasBundled":false,"quotes":[],"reads":0,"lastReadAt":null,"files":[],"versions":[]}}"#.utf8))
        default:
            return DeviceResponse(status: refusing ? 409 : 200, body: Data("{}".utf8))
        }
    }

    func changes() -> [JSONValue] {
        sent.filter { $0["type"] == .string("skills.change") }.compactMap { $0["payload"] }
    }
}

@MainActor
final class SkillsStoreTests: XCTestCase {
    func testAChangeSendsTheSkillTheActionAndTheVersionThenReadsAgain() async {
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        await store.load()
        let done = await store.change("expense-report", .restore, version: 1, reason: "换回")
        XCTAssertTrue(done)
        let changes = await server.changes()
        XCTAssertEqual(changes, [.object(["name": .string("expense-report"), "action": .string("restore"), "version": .number(1)])])
        XCTAssertNotNil(store.details["expense-report"])
    }

    func testAChangeTheServerRefusesPutsTheSwitchBack() async {
        let store = SkillsStore(gateway: ManageGateway(transport: SkillsServer(refusing: true)))
        await store.load()
        let done = await store.change("expense-report", .disable, reason: "停用")
        XCTAssertFalse(done)
        XCTAssertEqual(store.skill("expense-report")?.enabled, true)
        XCTAssertTrue(store.working.isEmpty)
    }

    func testDeletingTakesItOffTheListAndForgetsItsDetail() async {
        let store = SkillsStore(shelf: .demo())
        await store.loadDetail(SkillShelf.expenseName)
        XCTAssertNotNil(store.details[SkillShelf.expenseName])
        let done = await store.change(SkillShelf.expenseName, .delete, reason: "删除")
        XCTAssertTrue(done)
        XCTAssertNil(store.skill(SkillShelf.expenseName))
        XCTAssertNil(store.details[SkillShelf.expenseName])
        XCTAssertEqual(store.own, [])
        XCTAssertEqual(store.bundled.count, 2)
    }

    func testAServerWithoutSkillsHidesTheRowInsteadOfFailing() async {
        let store = SkillsStore(shelf: nil)
        await store.load()
        XCTAssertEqual(store.phase, .unsupported)
        XCTAssertTrue(store.skills.isEmpty)
    }
}
