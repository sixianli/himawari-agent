import XCTest

@MainActor
final class StagedStandby {
    private static let longestAnswer = 90.0
    private static let longEnoughToWake = 12.0
    private static let goesBackWithin = 60.0

    private let test: XCTestCase
    private let app: XCUIApplication
    private let backend: EndToEndBackend
    private let origin: String

    init(test: XCTestCase, app: XCUIApplication, backend: EndToEndBackend, origin: String) {
        self.test = test
        self.app = app
        self.backend = backend
        self.origin = origin
    }

    func turnOn() async throws {
        let folder = try await backend.prepareCall()
        try await backend.wearHeadset(true)
        app.terminate()
        app.launchEnvironment["HIMAWARI_STAGED_SENSES"] = folder
        app.launch()
        try await app.signInIfNeeded(backend: backend, origin: origin)
        let puck = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar.")).firstMatch
        XCTAssertTrue(app.waitFor(30) { puck.exists && puck.isHittable }, "Himawari is not at the top of the chat")
        puck.tap()
        for row in ["设置", "语音"] {
            let entry = app.buttons[row].firstMatch
            XCTAssertTrue(app.waitFor(20) { entry.exists }, "there is no way to the \(row) page")
            if !entry.isHittable { app.swipeUp() }
            entry.tap()
        }
        let standby = app.switches["voice.standby"].firstMatch
        XCTAssertTrue(standby.waitForExistence(timeout: 20), "the voice page has no standby switch")
        if standby.value as? String != "1" {
            standby.switches.firstMatch.exists ? standby.switches.firstMatch.tap() : standby.tap()
        }
        SystemAlerts.allow(within: 3)
        XCTAssertTrue(app.waitFor(10) { standby.value as? String == "1" }, "standby did not turn on")
        test.attachScreenshot("voice page with standby on", app: app)
        app.terminate()
        app.launch()
        try await app.signInIfNeeded(backend: backend, origin: origin)
        XCTAssertTrue(app.waitFor(30) { puck.exists }, "the chat did not come back after starting the app again")
    }

    func staysQuiet(hearing words: String) async throws {
        let before = try await backend.messages().count
        try await backend.say(words)
        XCTAssertFalse(app.waitFor(Self.longEnoughToWake) { self.end.exists }, "\(words) started a call")
        let after = try await backend.messages().count
        XCTAssertEqual(after, before, "\(words) put something into the main conversation")
        test.attachScreenshot("stayed quiet after \(words)", app: app)
    }

    func wakes(hearing words: String, and asked: String) async throws {
        let before = try await said().count
        try await backend.say(words)
        XCTAssertTrue(app.waitFor(20) { self.end.exists }, "calling the name in \(words) did not start a call")
        test.attachScreenshot("awake after \(words)", app: app)
        var answers: [String] = []
        let deadline = Date().addingTimeInterval(Self.longestAnswer)
        while Date() < deadline, answers.isEmpty {
            try await Task.sleep(for: .milliseconds(500))
            answers = try await Array(said().dropFirst(before))
        }
        let answer = try XCTUnwrap(answers.first, "nobody answered \(words)")
        XCTAssertEqual(answers.count, 1, "\(words) got \(answers)")
        XCTAssertTrue(answer.contains(asked), "some of the words after the name were lost: \(answer)")
        test.attachScreenshot("answer to \(words)", app: app)
    }

    func goesBackToWaiting() async throws {
        XCTAssertTrue(app.waitFor(Self.goesBackWithin) { !self.end.exists }, "the call did not end by itself after a quiet while")
        test.attachScreenshot("waiting again", app: app)
    }

    func toldTheServerItsNumbers(woke times: Int) async throws {
        var facts: [String] = []
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline, facts.filter({ $0 == "call_over" }).count < times {
            try await Task.sleep(for: .seconds(1))
            facts = try await backend.standbyFacts()
        }
        XCTAssertEqual(facts.filter { $0 == "woke" }.count, times, "the server was told \(facts)")
        XCTAssertEqual(facts.filter { $0 == "call_over" }.count, times, "the server was told \(facts)")
    }

    private var end: XCUIElement { app.buttons["voice.end"].firstMatch }

    private func said() async throws -> [String] {
        try await backend.messages()
            .filter { $0.role == "agent" && $0.status == "committed" && !$0.text.isEmpty }
            .map(\.text)
    }
}
