import Foundation
import HimawariCore
import SwiftUI
import XCTest
@testable import HimawariManage

private actor PreferencesServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private(set) var confirms: [String] = []
    private var revision = 4
    private var held: [CheckedContinuation<Void, Never>] = []
    private var holdsNextRead = false
    private var stored: [String: JSONValue] = [
        "name": .string("Andy"),
        "locale": .string("zh-CN"),
        "accent": .string("teal"),
        "theme": .string("dark"),
        "modelRef": .null,
        "thinkingLevel": .null,
    ]

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-11-26T00:00:30.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        let response = try await answer(body, confirm: confirm)
        await waitIfHeld()
        return response
    }

    func saveElsewhere(_ fields: [String: JSONValue]) {
        stored.merge(fields) { _, new in new }
        revision += 1
    }

    func holdNextRead() {
        holdsNextRead = true
    }

    func releaseHeldRead() {
        held.forEach { $0.resume() }
        held = []
    }

    var isHoldingARead: Bool { !held.isEmpty }

    private func waitIfHeld() async {
        guard holdsNextRead else { return }
        holdsNextRead = false
        await withCheckedContinuation { held.append($0) }
    }

    private func answer(_ body: [String: JSONValue], confirm: ConfirmPrompt?) throws -> DeviceResponse {
        sent.append(body)
        if let confirm { confirms.append(confirm.reason) }
        if body["type"] == .string("owner.preferences.set"), case .object(var fields)? = body["payload"] {
            fields.removeValue(forKey: "expectedRevision")
            stored = fields
            revision += 1
        }
        var payload = stored
        payload["revision"] = .number(Double(revision))
        payload["updatedAt"] = .string("2026-11-26T08:00:00.000Z")
        let encoded = try JSONEncoder().encode(JSONValue.object(["payload": .object(payload)]))
        return DeviceResponse(status: 200, body: encoded)
    }
}

private let models = ChatModels(defaultRef: "main", options: [
    ChatModel(ref: "main", name: "himawari-main", provider: "magpie", thinkingLevels: ["off", "low", "medium", "high"], automatic: true),
    ChatModel(ref: "flash", name: "DeepSeek V4.1 Flash", provider: "magpie", thinkingLevels: ["off", "high"]),
])

private actor AskedRefs {
    private(set) var refs: [String] = []
    func add(_ ref: String) { refs.append(ref) }
}

@MainActor
final class PersonalStoreTests: XCTestCase {
    private func store(_ server: PreferencesServer, models listed: ChatModels? = models) -> PersonalStore {
        PersonalStore(
            gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }),
            loadModels: { listed }
        )
    }

    func testLoadingShowsTheSavedNameAndTheServerDefaultModel() async {
        let personal = store(PreferencesServer())
        await personal.load()
        XCTAssertEqual(personal.phase, .loaded)
        XCTAssertEqual(personal.name, "Andy")
        XCTAssertEqual(personal.chosenModel?.ref, "main")
        XCTAssertEqual(personal.chosenModel.flatMap(personal.thinkingLevel(for:)), "medium")
        XCTAssertTrue(personal.canChooseModel)
    }

    func testRenamingKeepsEveryOtherSettingAndSendsTheRevisionItRead() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        try await personal.setName("  小安  ", reason: "你的称呼")
        let command = await server.sent.first { $0["type"] == .string("owner.preferences.set") }
        XCTAssertEqual(command?["payload"], .object([
            "name": .string("小安"),
            "locale": .string("zh-CN"),
            "accent": .string("teal"),
            "theme": .string("dark"),
            "modelRef": .null,
            "thinkingLevel": .null,
            "expectedRevision": .number(4),
        ]))
        let confirms = await server.confirms
        XCTAssertEqual(confirms, [])
        XCTAssertEqual(personal.name, "小安")
        XCTAssertEqual(personal.preferences?.revision, 5)
    }

    func testReadingAgainShowsWhatAnotherDeviceSavedAndTheNextSaveKeepsIt() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        await server.saveElsewhere(["name": .string("小安"), "modelRef": .string("flash"), "thinkingLevel": .string("high")])
        await personal.load()
        XCTAssertEqual(personal.name, "小安")
        XCTAssertEqual(personal.savedChoice, ModelChoice(modelRef: "flash", thinkingLevel: "high"))
        try await personal.setModel(try XCTUnwrap(models.options.first), thinkingLevel: "low", reason: "模型")
        XCTAssertEqual(personal.name, "小安")
        XCTAssertEqual(personal.preferences?.modelRef, "main")
    }

    func testAnOlderReadThatArrivesLateDoesNotReplaceTheNewerOne() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        await server.holdNextRead()
        let late = Task { await personal.load() }
        while await !server.isHoldingARead { await Task.yield() }
        try await personal.setName("小安", reason: "称呼")
        await server.releaseHeldRead()
        await late.value
        XCTAssertEqual(personal.name, "小安")
        XCTAssertEqual(personal.preferences?.revision, 5)
    }

    func testAnUntouchedDraftFollowsTheNewSettingAndAnEditedOneStays() {
        XCTAssertEqual(PersonalStore.nameDraft("Andy", saved: "Andy", fresh: "小安"), "小安")
        XCTAssertEqual(PersonalStore.nameDraft("Andy", saved: "Andy", fresh: nil), "")
        XCTAssertEqual(PersonalStore.nameDraft("", saved: nil, fresh: "小安"), "小安")
        XCTAssertEqual(PersonalStore.nameDraft("Andy L", saved: "Andy", fresh: "小安"), "Andy L")
        let saved = ModelChoice(modelRef: "main", thinkingLevel: "medium")
        let fresh = ModelChoice(modelRef: "flash", thinkingLevel: "high")
        XCTAssertEqual(saved.following(saved: saved, fresh: fresh), fresh)
        let picked = ModelChoice(modelRef: "main", thinkingLevel: "low")
        XCTAssertEqual(picked.following(saved: saved, fresh: fresh), picked)
    }

    func testOnlyComingBackFromTheBackgroundReadsAgain() {
        var foreground = ForegroundReturn()
        XCTAssertFalse(foreground.returned(to: .active))
        XCTAssertFalse(foreground.returned(to: .inactive))
        XCTAssertFalse(foreground.returned(to: .active))
        XCTAssertFalse(foreground.returned(to: .background))
        XCTAssertFalse(foreground.returned(to: .inactive))
        XCTAssertTrue(foreground.returned(to: .active))
        XCTAssertFalse(foreground.returned(to: .active))
    }

    func testClearingTheNameSavesNoName() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        try await personal.setName("   ", reason: "你的称呼")
        XCTAssertNil(personal.name)
    }

    func testChoosingAModelSavesItWithADepthThatModelHas() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        let flash = try XCTUnwrap(models.options.last)
        try await personal.setModel(flash, thinkingLevel: "medium", reason: "她用的模型")
        let command = await server.sent.first { $0["type"] == .string("owner.preferences.set") }
        guard case .object(let fields)? = command?["payload"] else { return XCTFail("no command") }
        XCTAssertEqual(fields["modelRef"], .string("flash"))
        XCTAssertEqual(fields["thinkingLevel"], .string("high"))
        XCTAssertEqual(fields["name"], .string("Andy"))
        XCTAssertEqual(personal.chosenModel?.ref, "flash")
        XCTAssertEqual(personal.chosenModel.flatMap(personal.thinkingLevel(for:)), "high")
    }

    func testNoModelRowWhenTheServerOffersNothingToChoose() async {
        let single = ChatModels(defaultRef: "main", options: [
            ChatModel(ref: "main", name: "himawari-main", provider: "magpie", thinkingLevels: ["off"]),
        ])
        let one = store(PreferencesServer(), models: single)
        await one.load()
        XCTAssertFalse(one.canChooseModel)
        let none = store(PreferencesServer(), models: nil)
        await none.load()
        XCTAssertFalse(none.canChooseModel)
        XCTAssertEqual(none.phase, .loaded)
    }

    func testRecheckReplacesTheListWithTheServersAnswerSoARecoveredModelLeavesTheRefusedGroup() async throws {
        let refused = ChatModel.Unavailable(provider: "magpie", reason: .refused, httpStatus: 403, detail: "subscription has ended", foundAt: "2026-12-19T01:36:00Z", checkedAt: "2026-12-19T01:36:00Z")
        let before = ChatModels(defaultRef: "main", options: [
            models.options[0],
            ChatModel(ref: "flash", name: "DeepSeek V4.1 Flash", provider: "magpie", thinkingLevels: ["off", "high"], unavailable: refused),
        ])
        let asked = AskedRefs()
        let personal = PersonalStore(
            gateway: ManageGateway(transport: PreferencesServer(), makeIdentifier: { "0123456789abcdef0123" }),
            loadModels: { before },
            refreshModels: { before },
            recheckModel: { ref in
                await asked.add(ref)
                return models
            }
        )
        await personal.load()
        await personal.refreshModelList()
        XCTAssertEqual(personal.models?.refusedByProvider.first?.models.map(\.ref), ["flash"])
        let flash = try XCTUnwrap(personal.model("flash"))
        await personal.recheck(flash)
        let refs = await asked.refs
        XCTAssertEqual(refs, ["flash"])
        XCTAssertTrue(personal.models?.refusedByProvider.isEmpty ?? false)
        XCTAssertTrue(personal.rechecking.isEmpty)
    }

    func testARecheckThatFailsToAnswerKeepsTheListItHad() async throws {
        let personal = PersonalStore(
            gateway: ManageGateway(transport: PreferencesServer(), makeIdentifier: { "0123456789abcdef0123" }),
            loadModels: { models },
            recheckModel: { _ in nil }
        )
        await personal.load()
        await personal.recheck(try XCTUnwrap(personal.model("flash")))
        XCTAssertEqual(personal.models, models)
    }

    func testANameLongerThanTheServerTakesIsCut() {
        XCTAssertEqual(PersonalStore.cleanName(String(repeating: "向", count: 50))?.count, PersonalStore.nameLimit)
    }
}
