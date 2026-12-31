import XCTest

@MainActor
final class AnswersUnderTheirQuestionTests: XCTestCase {
    private let module = "HimawariChat"
    private let firstQuestion = "我在哪里？"
    private let secondQuestion = "今天我恢复得咋样？"
    private let firstAnswer = "你在新宿站南口附近"
    private let secondAnswer = "昨晚睡了 7 小时 12 分"

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testAnAnswerThatStartedFirstStaysUnderItsOwnQuestionAndNothingPointsAtItWhileItIsVisible() {
        let app = DemoApp.launch("next-26-two-questions")
        let answer = labelled(firstAnswer, in: app)
        XCTAssertTrue(answer.waitForExistence(timeout: 15), "the first question was never answered")
        assertInOrder([firstQuestion, firstAnswer, secondQuestion, secondAnswer], in: app)
        XCTAssertFalse(app.buttons["chat.answerReady"].waitForExistence(timeout: 2), "a button points at an answer that is on screen")
        XCTAssertFalse(app.buttons["chat.answeredBelow"].exists, "an answer in its own place says it is further down")
        XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", firstQuestion)).count, 1, "an answer under its own question quotes it as well")
        assertGaps(in: app)
        attachScreenshot("two questions each with its own answer", app: app)
    }

    func testAnAnswerFinishedOutOfSightIsPointedAtAndOneTapGoesThereWithoutMovingWhatIsRead() {
        let app = DemoApp.launch("next-26-answer-out-of-sight")
        let reading = labelled(secondAnswer, in: app)
        XCTAssertTrue(reading.waitForExistence(timeout: 10), "the chat did not open")
        let ready = app.buttons["chat.answerReady"].firstMatch
        let before = reading.frame.maxY
        XCTAssertTrue(ready.waitForExistence(timeout: 15), "an answer finished off screen and nothing says so")
        XCTAssertEqual(reading.frame.maxY, before, accuracy: 1, "what was being read moved when the answer above it came in")
        XCTAssertEqual(ready.label, SourceText.zh(module, "chat.answerReady").replacingOccurrences(of: "%@", with: firstQuestion))
        XCTAssertTrue(DemoApp.isFingerSized(ready.frame.height), "the button is smaller than a fingertip: \(ready.frame)")
        XCTAssertLessThanOrEqual(ready.frame.maxY, app.descendants(matching: .any)["chat.input"].firstMatch.frame.minY, "the button covers the input")
        attachScreenshot("an answer finished out of sight", app: app)
        ready.tap()
        let answer = labelled(firstAnswer, in: app)
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { DemoApp.onScreen(answer, in: app) }, "tapping the button did not go to the answer")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !ready.exists }, "the button stays although the answer is on screen")
        attachScreenshot("the answer reached with one tap", app: app)
    }

    func testAnAnswerThatStartedAfterALaterOneComesLastWithItsQuestionAndItsOldPlacePointsToIt() {
        let app = DemoApp.launch("next-26-answered-below")
        let below = app.buttons["chat.answeredBelow"].firstMatch
        XCTAssertTrue(below.waitForExistence(timeout: 10), "nothing under the first question says where its answer is")
        XCTAssertEqual(below.label, SourceText.zh(module, "chat.answeredBelow"))
        XCTAssertGreaterThan(below.frame.minY, labelled(firstQuestion, in: app).frame.minY)
        XCTAssertLessThan(below.frame.maxY, labelled(secondQuestion, in: app).frame.minY, "the pointer is not under the first question")
        assertInOrder([firstQuestion, secondQuestion, secondAnswer, firstAnswer], in: app)
        XCTAssertGreaterThanOrEqual(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", firstQuestion)).count, 2, "the late answer does not quote the question it answers")
        attachScreenshot("an answer that came after a later one", app: app)
        below.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { DemoApp.onScreen(self.labelled(self.firstAnswer, in: app), in: app) }, "tapping the pointer did not go to the answer")
    }

    private func assertInOrder(_ words: [String], in app: XCUIApplication) {
        let tops = words.map { labelled($0, in: app).frame.minY }
        XCTAssertEqual(tops, tops.sorted(), "the chat reads in another order than \(words): \(tops)")
    }

    private func assertGaps(in app: XCUIApplication) {
        let answer = labelled(firstAnswer, in: app).frame
        let toItsAnswer = answer.minY - labelled(firstQuestion, in: app).frame.maxY
        let toTheNextMatter = labelled(secondQuestion, in: app).frame.minY - answer.maxY
        XCTAssertGreaterThan(toTheNextMatter, toItsAnswer, "a new matter stands as close as an answer does: \(toItsAnswer) and \(toTheNextMatter)")
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
