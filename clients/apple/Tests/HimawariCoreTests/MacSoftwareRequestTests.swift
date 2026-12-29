import Foundation
import Testing
@testable import HimawariCore

@Suite struct MacSoftwareRequestTests {
    static let job = UUID()
    static let mail = MacAppName(bundleId: "com.example.mail", name: "Mail")
    static let click: JSONObject = ["job": .string(job.uuidString), "app": .string("Mail"), "step": .string("click"), "element": .string("s1:3"), "label": .string("Send")]

    static func request(_ action: String, _ arguments: JSONObject) throws -> MacSoftwareRequest {
        try MacSoftwareRequest(action: action, arguments: DeviceActionArguments(arguments))
    }

    static func step(_ action: String, _ arguments: JSONObject, seen: [MacElement]) throws -> MacStep {
        guard case let .step(request) = try request(action, arguments) else { throw DeviceActionFailure(.badArguments) }
        #expect(request.job == job)
        return try request.step(in: mail, seen: seen)
    }

    static func send(token: String = "s1:3", x: Int = 0) throws -> MacElement {
        try MacSoftwareGateTests.element(#"{"role":"AXButton","label":"Send","element_token":"\#(token)","frame":{"x":\#(x),"y":0,"w":10,"h":10}}"#)
    }

    @Test func aStepIsTheOneOnTheCardAndKeepsWhatItCosts() throws {
        let send = try Self.send()
        let asked = Self.click.merging(["consequence": .string("sends")]) { $1 }
        #expect(try Self.step("mac_app.commit", asked, seen: [send]) == MacStep(bundleId: "com.example.mail", kind: .click(send), consequence: .sends))
        #expect(try Self.step("mac_app.change", asked, seen: [send]).consequence == .none)
    }

    @Test(arguments: ["none", "nothing", ""])
    func aStepThatNeedsAYesCannotSayItCostsNothing(_ consequence: String) {
        #expect(throws: DeviceActionFailure(.badArguments)) {
            _ = try Self.request("mac_app.commit", Self.click.merging(["consequence": .string(consequence)]) { $1 })
        }
    }

    @Test func aCardThatNamesAnotherButtonOrAnotherAppDoesNothing() throws {
        let send = try Self.send()
        for wrong: JSONObject in [["label": .string("Save draft")], ["label": .null], ["app": .string("Notes")]] {
            let arguments = Self.click.merging(wrong) { $1 }.filter { $0.value != .null }
            #expect(throws: DeviceActionFailure(MacSoftwareReason.notWhatTheCardSays.reason)) { _ = try Self.step("mac_app.change", arguments, seen: [send]) }
        }
        #expect(throws: DeviceActionFailure(MacSoftwareReason.lookAgain.reason)) { _ = try Self.step("mac_app.change", Self.click, seen: []) }
    }

    @Test func aButtonWithoutANameHasToBeAskedAboutWithoutOne() throws {
        let nameless = try MacSoftwareGateTests.element(#"{"role":"AXButton","label":"","element_token":"s1:3"}"#)
        #expect(throws: DeviceActionFailure(MacSoftwareReason.notWhatTheCardSays.reason)) { _ = try Self.step("mac_app.change", Self.click, seen: [nameless]) }
        #expect(try Self.step("mac_app.change", Self.click.filter { $0.key != "label" }, seen: [nameless]).kind == .click(nameless))
    }

    @Test func aStepWithoutWhatItNeedsIsNotStarted() {
        for incomplete: JSONObject in [["step": .string("type")], ["step": .string("shortcut")], ["step": .string("shortcut"), "keys": .array([])], ["step": .string("drag")], ["job": .string("job-1")]] {
            #expect(throws: DeviceActionFailure(.badArguments)) { _ = try Self.request("mac_app.change", Self.click.merging(incomplete) { $1 }) }
        }
        #expect(throws: DeviceActionFailure(.notSupported)) { _ = try Self.request("mac_app.erase", Self.click) }
    }

    @Test func aControlIsFoundAgainOnlyWhenThereIsNoDoubtWhichOneItIs() throws {
        let before = try Self.send(token: "s1:3", x: 5)
        let moved = try Self.send(token: "s2:9", x: 40)
        let still = try Self.send(token: "s2:8", x: 5)
        #expect(before.again(in: [moved]) == moved)
        #expect(before.again(in: [moved, still]) == still)
        #expect(before.again(in: [moved, moved]) == nil)
        #expect(before.again(in: []) == nil)
    }

    @Test func aPasswordFieldIsListedWithoutItsContents() throws {
        let field = try MacSoftwareGateTests.element(#"{"role":"AXTextField","subrole":"AXSecureTextField","value":"hunter2","element_token":"s1:1"}"#)
        #expect(field.listed == ["role": .string("AXTextField"), "element": .string("s1:1"), "password": .bool(true)])
        let long = try MacSoftwareGateTests.element(#"{"role":"AXTextArea","value":"\#(String(repeating: "a", count: 4001))"}"#)
        #expect(long.listed["value"]?.string?.count == 4000)
        #expect(long.listed["valueCut"] == .bool(true))
    }

    @Test func everyReasonIsWrittenInAllThreeLanguages() {
        let decisions: [MacStepDecision] = [.askAboutTheApp, .askAboutTheStep, .passwordApp, .terminalOnlyReads, .passwordField, .systemSettings, .himawariItself, .notInstalled]
        let reasons: [MacSoftwareReason] = decisions.map(MacSoftwareReason.refused) + [
            .systemPermissionMissing(app: "Mail"), .ownerIsUsingTheApp, .ownerKeepsTyping, .noWindow, .lookAgain, .notWhatTheCardSays,
            .busy(app: "Mail"), .jobEnded, .appDidNotTakeIt, .nothingKept, .endedHalfway, .changedSince,
        ]
        for reason in reasons {
            #expect(Set(AnswerLocale.allCases.map { reason.reason.text($0) }).count == 3)
        }
    }
}
