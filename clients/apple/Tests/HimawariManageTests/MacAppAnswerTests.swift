import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

@MainActor
final class MacAppAnswerTests: XCTestCase {
    private final class Kept {
        var apps: [PendingApproval.MacApp] = []
    }

    private let approval = DeviceActionsDemo.macApp(runId: "run_1")[0]

    private func model(on device: String?, known: Bool = true, reply: ApprovalResponse = .recorded(status: "approved"), kept: Kept, answers: @escaping @MainActor (ApprovalAnswer, ApprovalAllowFor) -> Void = { _, _ in }) -> DeviceActionsModel {
        DeviceActionsModel(
            pending: [approval], handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [],
            send: { _, answer, allowFor, _ in
                answers(answer, allowFor)
                return reply
            },
            macApps: device == nil ? nil : MacAppKeeper(canKeep: { _ in known }, keep: { kept.apps.append($0) }),
            thisDevice: device
        )
    }

    func testAlwaysOnTheMacTheCardIsAboutGoesOnThatMacsOwnListAndTellsTheServerOnlyYesThisOnce() async throws {
        let app = try XCTUnwrap(approval.display?.macApp)
        let kept = Kept()
        var sent: [String] = []
        let model = model(on: app.deviceId, kept: kept) { sent.append("\($0.rawValue) \($1.rawValue)") }
        XCTAssertEqual(model.choice(for: app), .here)
        let answered = await model.alwaysUse(app, answering: approval)
        XCTAssertTrue(answered)
        XCTAssertEqual(kept.apps, [app])
        XCTAssertEqual(sent, ["approved once"])
    }

    func testYesThisOnceAndNoPutNothingOnTheList() async throws {
        let app = try XCTUnwrap(approval.display?.macApp)
        for approved in [true, false] {
            let kept = Kept()
            await model(on: app.deviceId, kept: kept).respond(approval, approved: approved)
            XCTAssertTrue(kept.apps.isEmpty)
        }
    }

    func testAPhoneOrAnotherMacCannotPutTheAppOnTheListAndSaysWhereItCanBeDone() async throws {
        let app = try XCTUnwrap(approval.display?.macApp)
        for device in [nil, "dev_another_mac"] {
            let kept = Kept()
            let model = model(on: device, kept: kept)
            XCTAssertEqual(model.choice(for: app), .onThatMac)
            let answered = await model.alwaysUse(app, answering: approval)
            XCTAssertFalse(answered)
            XCTAssertTrue(kept.apps.isEmpty)
            XCTAssertEqual(model.pending, [approval])
        }
    }

    func testAnAppThisMacDoesNotKnowByThatNameIsNeverOfferedForAlways() async throws {
        let app = try XCTUnwrap(approval.display?.macApp)
        let kept = Kept()
        let model = model(on: app.deviceId, known: false, kept: kept)
        XCTAssertEqual(model.choice(for: app), .onceOnly)
        await model.alwaysUse(app, answering: approval)
        XCTAssertTrue(kept.apps.isEmpty)
    }

    func testAnAnswerThatCameTooLatePutsNothingOnTheList() async throws {
        let app = try XCTUnwrap(approval.display?.macApp)
        let kept = Kept()
        let answered = await model(on: app.deviceId, reply: .changed, kept: kept).alwaysUse(app, answering: approval)
        XCTAssertFalse(answered)
        XCTAssertTrue(kept.apps.isEmpty)
    }
}
