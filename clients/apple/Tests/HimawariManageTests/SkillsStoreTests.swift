import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor SkillsServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private let refusing: Bool
    private let holdsTheImport: Bool
    private var heldImport: CheckedContinuation<Void, Never>?

    var isHoldingTheImport: Bool { heldImport != nil }

    init(refusing: Bool = false, holdsTheImport: Bool = false) {
        self.refusing = refusing
        self.holdsTheImport = holdsTheImport
    }

    func letTheImportGo() {
        heldImport?.resume()
        heldImport = nil
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-22T00:00:30.000Z"}"#.utf8))
        }
        return await answer(try JSONDecoder().decode([String: JSONValue].self, from: json))
    }

    private func answer(_ body: [String: JSONValue]) async -> DeviceResponse {
        sent.append(body)
        if holdsTheImport, body["type"] == .string("skills.import.read") {
            await withCheckedContinuation { heldImport = $0 }
        }
        let item = #""name":"expense-report","title":"做报销表","description":"d","origin":"owner","enabled":true,"broken":false,"version":1"#
        switch body["type"] {
        case .string("skills.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"skills":[{\#(item)}]}}"#.utf8))
        case .string("skills.detail.read"):
            return DeviceResponse(status: 200, body: Data(#"{"payload":{\#(item),"hasBundled":false,"quotes":[],"reads":0,"lastReadAt":null,"files":[],"versions":[]}}"#.utf8))
        case .string("skills.import.read") where refusing:
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"digest":"abc","problem":"zip 解不开","package":null}}"#.utf8))
        case .string("skills.import.read"):
            let skill = #"{"name":"notes","title":"写会议纪要","description":"d","state":"new","replaces":null,"files":[{"path":"SKILL.md","text":"先写结论","sizeBytes":12}],"changes":[]}"#
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"digest":"abc","problem":null,"package":{"format":"agent-plugins","name":"meetings","title":"开会","version":null,"skills":[\#(skill)],"unreadable":[],"connections":[{"name":"calendar","url":"https://calendar.example/mcp"}],"leftOut":[{"kind":"automatic-command","count":1}]}}}"#.utf8))
        case .string("skills.trial.read") where !refusing:
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"name":"expense-report","tasks":[{"objective":"整理收据","candidate":null,"baseline":null}]}}"#.utf8))
        case .string("skills.export.read") where !refusing:
            return DeviceResponse(status: 200, body: Data(#"{"payload":{"name":"expense-report","format":"plugin","fileName":"expense-report-plugin.zip","archiveBase64":"UEsFBg==","generatedAt":"2026-12-22T00:31:00.000Z"}}"#.utf8))
        default:
            return DeviceResponse(status: refusing ? 409 : 200, body: Data("{}".utf8))
        }
    }

    func changes(_ type: String = "skills.change") -> [JSONValue] {
        sent.filter { $0["type"] == .string(type) }.compactMap { $0["payload"] }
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

    private func file(_ bytes: [UInt8]) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).zip")
        try Data(bytes).write(to: url)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    func testAFileIsOpenedFirstAndInstallingSendsTheSameBytesWithWhatWasSeen() async throws {
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        await store.preview(try file([1, 2, 3]))
        XCTAssertEqual(store.importedSkills.map(\.title), ["写会议纪要"])
        let before = await server.changes("skills.import")
        XCTAssertEqual(before, [])
        let installed = await store.install(reason: "装上")
        XCTAssertTrue(installed)
        let sent = await server.changes("skills.import")
        XCTAssertEqual(sent, [.object(["archiveBase64": .string("AQID"), "digest": .string("abc")])])
    }

    #if canImport(Darwin)
    func testAFolderIsSentAsAZip() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        try Data("---\nname: notes\n---\n".utf8).write(to: folder.appendingPathComponent("SKILL.md"))
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        await store.preview(folder)
        guard case .object(let payload)? = await server.sent.last?["payload"], case .string(let archive)? = payload["archiveBase64"] else {
            return XCTFail("the folder was not sent")
        }
        XCTAssertEqual(Data(base64Encoded: archive)?.prefix(2), Data([0x50, 0x4B]))
    }
    #endif

    func testAFileThatCannotBeInstalledSaysWhyAndOffersNothingToInstall() async throws {
        let server = SkillsServer(refusing: true)
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        await store.preview(try file([1]))
        XCTAssertEqual(store.importing, .refused("zip 解不开"))
        let installed = await store.install(reason: "装上")
        XCTAssertFalse(installed)
        let sent = await server.changes("skills.import")
        XCTAssertEqual(sent, [])
        await store.preview(URL(fileURLWithPath: "/nowhere/missing.zip"))
        XCTAssertEqual(store.importing, .failed)
    }

    func testAFileThatCouldNotBeReadCanBeReadAgainWithoutChoosingItTwice() async throws {
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        let late = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).zip")
        await store.preview(late)
        XCTAssertEqual(store.importing, .failed)
        addTeardownBlock { try? FileManager.default.removeItem(at: late) }
        try Data([1, 2, 3]).write(to: late)
        await store.previewAgain()
        XCTAssertEqual(store.importedSkills.map(\.title), ["写会议纪要"])
    }

    func testClosingAnInstallForgetsTheFileAndLeavesNothingToInstall() async throws {
        let server = SkillsServer()
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        await store.preview(try file([1]))
        XCTAssertFalse(store.importedSkills.isEmpty)
        store.dropImport()
        XCTAssertNil(store.importing)
        await store.previewAgain()
        XCTAssertNil(store.importing)
        let installed = await store.install(reason: "装上")
        XCTAssertFalse(installed)
    }

    func testAFileStillBeingReadStaysClosedOnceItIsClosed() async throws {
        let server = SkillsServer(holdsTheImport: true)
        let store = SkillsStore(gateway: ManageGateway(transport: server))
        let picked = try file([1])
        let reading = Task { await store.preview(picked) }
        while await !server.isHoldingTheImport { await Task.yield() }
        XCTAssertEqual(store.importing, .reading)
        store.dropImport()
        await server.letTheImportGo()
        await reading.value
        XCTAssertNil(store.importing)
    }

    func testAWholePluginIsTurnedOffTogetherAndNothingElseIs() async throws {
        let store = SkillsStore(shelf: .demoInstalled())
        await store.loadDetail(SkillShelf.notesName)
        let package = try XCTUnwrap(store.details[SkillShelf.notesName]?.package)
        let done = await store.changePackage(package, enabled: false, reason: "停用")
        XCTAssertTrue(done)
        XCTAssertEqual(Set(store.skills.filter { !$0.enabled }.map(\.name)), Set(package.skills + ["writing-skills"]))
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
