import XCTest

@MainActor
final class StagedCall {
    typealias Check = @MainActor (_ answer: String, _ expected: String?, _ moment: String) -> Void

    private static let newPictureReachesTheServer = 8.0
    private static let longestAnswer = 90.0
    private static let talksAlone = 8.0
    private static let stopsWithin = 4.0
    private static let wholeLongAnswer = 40.0
    private static let stoppedForAVoice = "voices-1-mistakes-0"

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

    func goThrough(check: Check) async throws {
        let folder = try await backend.prepareCall()
        let broccoli = try await backend.show("broccoli", on: .camera)
        let weather = try await backend.show("weather", on: .screen)
        try await begin(in: folder)

        open(.camera)
        try await ask("what-is-this-1", showing: broccoli, "right after opening the camera", check)
        try await ask("what-is-this-2", showing: broccoli, "asked again with the camera still open", check)
        let laptop = try await backend.show("laptop", on: .camera)
        try await Task.sleep(for: .seconds(Self.newPictureReachesTheServer))
        try await ask("what-is-this-3", showing: laptop, "after the camera turned to something else", check)
        close()
        try await ask("what-is-this-1", showing: nil, "with the camera closed", check)
        open(.camera)
        try await ask("what-is-this-2", showing: laptop, "right after opening the camera again", check)
        close()
        open(.screen)
        try await ask("what-is-this-3", showing: weather, "right after showing the phone screen", check)
        close()
        hangUp()
    }

    func cutIn() async throws {
        try await begin(in: backend.prepareCall())
        let wordsBefore = try await ownerWords()
        let answersBefore = try await said().count
        let callsBefore = try await backend.toldByCalls().reports.count
        let speaking = AppStrings.text("voice.status.speaking")
        try await backend.say("what-is-this-1", answer: "long")
        XCTAssertTrue(app.waitFor(Self.longestAnswer) { self.status == speaking }, "Himawari never started talking")
        let began = try await ownerWords() - wordsBefore
        XCTAssertEqual(began, 1, "before anyone cut in, the call kept \(began) sentences")
        try await Task.sleep(for: .seconds(Self.talksAlone))
        XCTAssertEqual(status, speaking, "Himawari stopped by itself though nobody spoke")
        let alone = try await ownerWords() - wordsBefore
        XCTAssertEqual(alone, 1, "Himawari took its own voice for the owner's")
        test.attachScreenshot("Himawari talks on and can be cut in on", app: app)

        try await backend.say("what-is-this-2")
        let stopsBy = Date().addingTimeInterval(Self.stopsWithin)
        var heard = false
        while !heard, Date() < stopsBy {
            try await Task.sleep(for: .milliseconds(200))
            heard = try await backend.toldByCalls().conditions.contains { $0.microphone.contains(Self.stoppedForAVoice) }
        }
        XCTAssertTrue(heard, "Himawari talked on over the owner's voice")
        test.attachScreenshot("the owner cut in", app: app)
        let deadline = Date().addingTimeInterval(Self.longestAnswer)
        while Date() < deadline, try await said().count < answersBefore + 2 { try await Task.sleep(for: .milliseconds(500)) }
        let answers = try await Array(said().dropFirst(answersBefore))
        XCTAssertEqual(answers.count, 2, "what was said over Himawari got no answer of its own: \(answers)")
        hangUp()

        var told = try await backend.toldByCalls()
        for _ in 0 ..< 40 where told.reports.count == callsBefore {
            try await Task.sleep(for: .milliseconds(500))
            told = try await backend.toldByCalls()
        }
        let report = try XCTUnwrap(told.reports.dropFirst(callsBefore).last, "the call left no report")
        XCTAssertEqual(report.cutIns, 1, "\(report)")
        XCTAssertLessThan(report.phoneSpokeSeconds, Self.wholeLongAnswer, "Himawari read the long answer to its end")
        XCTAssertTrue(told.conditions.contains { $0.microphone.contains(Self.stoppedForAVoice) }, "\(told.conditions)")
    }

    private var status: String { app.descendants(matching: .any)["voice.status"].firstMatch.label }

    private func ownerWords() async throws -> Int {
        try await backend.messages().filter { $0.role != "agent" && !$0.text.isEmpty }.count
    }

    private func begin(in folder: String) async throws {
        app.terminate()
        app.launchEnvironment["HIMAWARI_STAGED_SENSES"] = folder
        app.launch()
        try await app.signInIfNeeded(backend: backend, origin: origin)
        let start = app.buttons["voice.start"].firstMatch
        XCTAssertTrue(app.waitFor(30) { start.exists && start.isHittable }, "the input bar has no button that starts a call")
        start.tap()
        XCTAssertTrue(
            app.waitFor(60) { self.sight.exists && self.sight.isHittable && self.sight.isEnabled },
            "the call never offered to look"
        )
    }

    private func hangUp() {
        app.buttons["voice.end"].firstMatch.tap()
        XCTAssertTrue(app.buttons["voice.start"].firstMatch.waitForExistence(timeout: 30), "the call did not end")
    }

    private var sight: XCUIElement {
        app.buttons["voice.sight"].firstMatch
    }

    private func open(_ shown: EndToEndBackend.Shown) {
        sight.tap()
        let choice = app.buttons[AppStrings.text("voice.sight.\(shown.rawValue)")].firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 10), "the call does not offer to look at the \(shown.rawValue)")
        choice.tap()
    }

    private func close() {
        let closing = AppStrings.text("voice.sight.close")
        XCTAssertTrue(app.waitFor(10) { self.sight.label == closing && self.sight.isHittable }, "nothing is open to close")
        sight.tap()
        XCTAssertTrue(app.waitFor(10) { self.sight.exists && self.sight.label != closing }, "the picture stayed open")
    }

    private func ask(_ question: String, showing expected: String?, _ moment: String, _ check: Check) async throws {
        let before = try await said().count
        try await backend.say(question)
        var answers: [String] = []
        let deadline = Date().addingTimeInterval(Self.longestAnswer)
        while Date() < deadline, answers.isEmpty {
            try await Task.sleep(for: .milliseconds(500))
            answers = try await Array(said().dropFirst(before))
        }
        test.attachScreenshot("call \(moment)", app: app)
        let answer = try XCTUnwrap(answers.first, "\(moment), no answer came")
        XCTAssertEqual(answers.count, 1, "\(moment), one question got \(answers)")
        check(answer, expected, moment)
        XCTAssertTrue(
            app.waitFor(20) { self.app.texts(containing: String(answer.prefix(8))).firstMatch.exists },
            "\(moment), the answer never showed in the chat"
        )
    }

    private func said() async throws -> [String] {
        try await backend.messages()
            .filter { $0.role == "agent" && $0.status == "committed" && !$0.text.isEmpty }
            .map(\.text)
    }
}
