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
        case .string("skills.trial.read") where !refusing:
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"name":"expense-report","tasks":[{"objective":"整理收据","candidate":null,"baseline":null}]}}"#.utf8))
        case .string("skills.export.read") where !refusing:
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"name":"expense-report","format":"plugin","fileName":"expense-report-plugin.zip","archiveBase64":"UEsFBg==","generatedAt":"2026-12-22T00:31:00.000Z"}}"#.utf8))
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

    func testAnExportIsAFileNamedByTheServerInTheFormatThatWasAskedFor() async throws {
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        let exported = await store.export("expense-report", as: .plugin)
        let file = try XCTUnwrap(exported)
        XCTAssertEqual(file.lastPathComponent, "expense-report-plugin.zip")
        XCTAssertEqual(try Data(contentsOf: file), Data([0x50, 0x4B, 0x05, 0x06]))
        let asked = await server.sent.last?["payload"]
        XCTAssertEqual(asked, .object(["name": .string("expense-report"), "format": .string("plugin")]))
        XCTAssertTrue(store.working.isEmpty)
    }

    func testWhatATrialMadeIsReadByTheNameOfTheSkill() async throws {
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        let work = try await store.trial("expense-report")
        XCTAssertEqual(work.tasks.map(\.objective), ["整理收据"])
        let asked = await server.sent.last?["payload"]
        XCTAssertEqual(asked, .object(["name": .string("expense-report")]))
    }

    func testAnExportTheServerRefusesLeavesNoFile() async {
        let store = SkillsStore(gateway: ManageGateway(transport: SkillsServer(refusing: true)))
        let exported = await store.export("expense-report", as: .skill)
        XCTAssertNil(exported)
        XCTAssertTrue(store.working.isEmpty)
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
