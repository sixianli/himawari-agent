import UIKit
import XCTest

@MainActor
final class PerceptionDeletionTests: XCTestCase {
    private let module = "HimawariSenses"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testSwipingAnEpisodeAsksFirstAndCancelKeepsIt() {
        let app = DemoApp.launch("next-7-delete-perception")
        let meeting = SourceText.zh(module, "demo.meeting")
        let row = episodeRow(meeting, in: app)
        let deleted = deletedNotice(in: app)
        swipeToDelete(row, in: app)
        let question = SourceText.zh(module, "delete.confirmEpisode").replacingOccurrences(of: "%@", with: meeting)
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5), "swiping to delete did not ask \(question)")
        dismissWithoutDeleting(in: app)
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !app.staticTexts[question].exists }, "cancel did not close the question")
        XCTAssertFalse(deleted.waitForExistence(timeout: 2), "cancel still deleted the episode")
        XCTAssertTrue(row.exists, "cancel removed the episode from the list")
        swipeToDelete(row, in: app)
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5), "the second swipe did not ask again")
        app.buttons[SourceText.zh(module, "detail.delete")].firstMatch.tap()
        XCTAssertTrue(deleted.waitForExistence(timeout: 10), "confirming did not report how many records were deleted")
        app.buttons[SourceText.zh(module, "detail.ok")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !deleted.exists }, "the deleted notice did not go away")
    }

    func testVariantsProbe272() {
        for variant in ["original", "section", "sectionPicker", "separator", "still", "original"] {
            let app = DemoApp.launch("next-7-delete-perception", arguments: ["-probe.variant", variant])
            let row = episodeRow(SourceText.zh(module, "demo.meeting"), in: app)
            Thread.sleep(forTimeInterval: 1)
            let days = app.buttons[SourceText.zh(module, "delete.segment.days")].firstMatch
            var gone: [Bool] = []
            for _ in 0..<3 {
                days.tap()
                gone.append(DemoApp.waitUntil(timeout: 3) { !row.exists })
                if gone.last == true { break }
            }
            print("UI_PROBE variant \(variant) gone=\(gone) frame=\(days.frame) \(app.segmentedControls.firstMatch.frame)")
            app.terminate()
        }
        for scene in ["next-15-her-files", "next-22-her-skill-trial-work", "next-8-step-json", "17-today-more-1-approvals", "next-14-her-developer", "next-16-her-past", "next-18-her-file-changes"] {
            let app = DemoApp.launch(scene)
            let control = app.segmentedControls.firstMatch
            guard control.waitForExistence(timeout: 8) else { print("UI_PROBE scene \(scene) none"); app.terminate(); continue }
            Thread.sleep(forTimeInterval: 1)
            let other = control.buttons.element(boundBy: 1)
            var chosen: [Bool] = []
            for _ in 0..<3 {
                other.tap()
                chosen.append(DemoApp.waitUntil(timeout: 3) { other.isSelected })
                if chosen.last == true { break }
            }
            print("UI_PROBE scene \(scene) chosen=\(chosen)")
            app.terminate()
        }
        let setup = DemoApp.launch("next-20-her-chat-app-setup")
        print("UI_PROBE fields \(setup.secureTextFields.allElementsBoundByIndex.map { "\($0.label)|\($0.placeholderValue ?? "")|\($0.isHittable)" }) \(setup.textFields.allElementsBoundByIndex.map { "\($0.label)|\($0.isHittable)" })")
        XCTFail("probe")
    }

    func testTheSegmentsSwitchBetweenEpisodesAndDays() {
        let app = DemoApp.launch("next-7-delete-perception")
        let row = episodeRow(SourceText.zh(module, "demo.meeting"), in: app)
        app.buttons[SourceText.zh(module, "delete.segment.days")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !row.exists }, "switching to days still lists the episodes")
        app.buttons[SourceText.zh(module, "delete.segment.episodes")].firstMatch.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5), "switching back to episodes did not list them again")
    }

    func testTappingADayAsksBeforeDeletingItAndCancelKeepsIt() {
        let app = DemoApp.launch("next-7-delete-perception-days")
        let today = SourceText.zh(module, "delete.today")
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", today)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the list by day has no row for today")
        XCTAssertTrue(app.staticTexts[SourceText.zh(module, "delete.confirmBody")].firstMatch.exists, "the page does not say that deleting cannot be undone")
        row.tap()
        let question = SourceText.zh(module, "delete.confirmDay").replacingOccurrences(of: "%@", with: today)
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5), "tapping a day did not ask \(question)")
        dismissWithoutDeleting(in: app)
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !app.staticTexts[question].exists }, "cancel did not close the question")
        XCTAssertFalse(deletedNotice(in: app).waitForExistence(timeout: 2), "cancel still deleted the day")
        XCTAssertTrue(row.exists, "cancel removed the day from the list")
    }

    func testDeletingAWholeEpisodeAsksFirst() {
        let app = DemoApp.launch("next-7-delete-perception-episode")
        let whole = app.buttons[SourceText.zh(module, "delete.wholeEpisode")].firstMatch
        XCTAssertTrue(whole.waitForExistence(timeout: 10), "the episode page has no button to delete the whole episode")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(whole, in: app), "could not scroll to the delete button")
        whole.tap()
        let question = app.staticTexts[SourceText.zh(module, "delete.confirmThisEpisode")]
        XCTAssertTrue(question.waitForExistence(timeout: 5), "deleting the whole episode did not ask first")
        app.buttons[SourceText.zh(module, "detail.delete")].firstMatch.tap()
        let deleted = deletedNotice(in: app)
        XCTAssertTrue(deleted.waitForExistence(timeout: 10), "confirming did not report how many records were deleted")
        app.buttons[SourceText.zh(module, "detail.ok")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !deleted.exists }, "the deleted notice did not go away")
        XCTAssertTrue(app.buttons[SourceText.zh(module, "delete.segment.episodes")].firstMatch.waitForExistence(timeout: 5), "after deleting, the page did not go back to the list")
    }

    private func dismissWithoutDeleting(in app: XCUIApplication) {
        let cancel = app.buttons[SourceText.zh(module, "detail.cancel")].firstMatch
        if cancel.exists, cancel.isHittable {
            cancel.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        }
    }

    private func episodeRow(_ title: String, in app: XCUIApplication) -> XCUIElement {
        let row = app.cells.containing(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the list has no episode \(title)")
        return row
    }

    private func swipeToDelete(_ row: XCUIElement, in app: XCUIApplication) {
        row.swipeLeft()
        let button = row.buttons[SourceText.zh(module, "delete.swipe")].firstMatch
        let anywhere = app.buttons[SourceText.zh(module, "delete.swipe")].firstMatch
        let target = button.waitForExistence(timeout: 3) ? button : anywhere
        XCTAssertTrue(target.waitForExistence(timeout: 3), "swiping left on the episode showed no delete button")
        target.tap()
    }

    private func deletedNotice(in app: XCUIApplication) -> XCUIElement {
        let text = SourceText.zh(module, "detail.deleted").replacingOccurrences(of: "%d", with: "1")
        return app.staticTexts[text].firstMatch
    }
}
