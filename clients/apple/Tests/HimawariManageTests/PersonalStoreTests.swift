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
    private var refusesSaves = false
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

    func refuseSaves() {
        refusesSaves = true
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
            guard !refusesSaves else { return DeviceResponse(status: 409, body: Data(#"{"error":{"code":"REVISION_CONFLICT"}}"#.utf8)) }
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
        XCTAssertEqual(personal.choice, ModelChoice(modelRef: "main", thinkingLevel: nil))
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
        try await personal.choose(try XCTUnwrap(models.options.first))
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

    private func savedChoices(_ server: PreferencesServer) async -> [[JSONValue?]] {
        await server.sent.compactMap { command in
            guard command["type"] == .string("owner.preferences.set"), case .object(let fields)? = command["payload"] else { return nil }
            return [fields["modelRef"], fields["thinkingLevel"], fields["name"]]
        }
    }

    func testChoosingAModelKeepsTheStrengthOrTakesTheClosestOneItHas() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        let main = try XCTUnwrap(personal.model("main"))
        let flash = try XCTUnwrap(personal.model("flash"))
        try await personal.choose(flash)
        try await personal.choose(main)
        try await personal.chooseThinkingLevel("medium")
        try await personal.choose(flash)
        let saved = await savedChoices(server)
        XCTAssertEqual(saved, [
            [.string("flash"), .null, .string("Andy")],
            [.string("main"), .null, .string("Andy")],
            [.string("main"), .string("medium"), .string("Andy")],
            [.string("flash"), .string("off"), .string("Andy")],
        ])
        XCTAssertEqual(personal.choice, ModelChoice(modelRef: "flash", thinkingLevel: "off"))
        try await personal.chooseThinkingLevel(nil)
        XCTAssertEqual(personal.choice, ModelChoice(modelRef: "flash", thinkingLevel: nil))
    }

    func testTappingTheModelAndStrengthAlreadyInUseSavesNothing() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        let flash = try XCTUnwrap(personal.model("flash"))
        try await personal.choose(flash)
        try await personal.choose(flash)
        try await personal.chooseThinkingLevel(nil)
        let saved = await savedChoices(server)
        XCTAssertEqual(saved.count, 1)
    }

    func testTheLastTapWinsWhileAnEarlierOneIsStillBeingSaved() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        let flash = try XCTUnwrap(personal.model("flash"))
        await server.holdNextRead()
        let first = Task { try await personal.choose(flash) }
        while await !server.isHoldingARead { await Task.yield() }
        XCTAssertEqual(personal.choice.modelRef, "flash")
        try await personal.chooseThinkingLevel("high")
        try await personal.chooseThinkingLevel("off")
        XCTAssertEqual(personal.choice, ModelChoice(modelRef: "flash", thinkingLevel: "off"))
        await server.releaseHeldRead()
        try await first.value
        let saved = await savedChoices(server)
        XCTAssertEqual(saved.map { $0[1] }, [.null, .string("off")])
        XCTAssertEqual(personal.choice, ModelChoice(modelRef: "flash", thinkingLevel: "off"))
        XCTAssertNil(personal.choosing)
    }

    func testAChoiceTheServerRefusesGoesBackToTheSavedOne() async throws {
        let server = PreferencesServer()
        let personal = store(server)
        await personal.load()
        await server.refuseSaves()
        do {
            try await personal.choose(try XCTUnwrap(personal.model("flash")))
            XCTFail("a refused save was reported as saved")
        } catch {}
        XCTAssertEqual(personal.choice, ModelChoice(modelRef: "main", thinkingLevel: nil))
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

    func testTheChatModelIsTheOneBehindAutomaticUntilTheOwnerPicksOne() async throws {
        let answer = Data(#"{"automatic":{"name":"Sonnet 5.5","thinkingLevel":null,"hardMessagesThinkMore":true,"since":null,"examined":false},"jobs":[{"job":"thread-title","name":"Haiku 5.5","exam":{"questions":8,"finishedAt":"2027-01-05T03:00:00.000Z","reason":"as_right_and_cheaper","standings":[{"name":"Haiku 5.5","passed":8,"medianMs":600}]}},{"job":"acceptance","name":null,"exam":null}]}"#.utf8)
        let jobs = try JSONDecoder().decode(ModelJobs.self, from: answer)
        let personal = PersonalStore(
            gateway: ManageGateway(transport: PreferencesServer(), makeIdentifier: { "0123456789abcdef0123" }),
            loadModels: { models },
            loadModelJobs: { jobs }
        )
        await personal.load()
        XCTAssertEqual(personal.chatModelName, "Sonnet 5.5")
        XCTAssertEqual(personal.modelJob("thread-title")?.exam?.standings.first?.passed, 8)
        XCTAssertNil(personal.modelJob("acceptance")?.exam)
        XCTAssertNil(personal.modelJob("unknown"))
        try await personal.choose(try XCTUnwrap(personal.model("flash")))
        XCTAssertEqual(personal.chatModelName, "DeepSeek V4.1 Flash")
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
