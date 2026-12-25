import UIKit
import XCTest

@MainActor
final class SensesPageTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testEveryRowOnTheSensesPageOpensAPageYouCanGoBackFrom() throws {
        let app = DemoApp.launch("19-senses-1-overview")
        let page = app.scrollViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the senses page has no scroll view")
        Thread.sleep(forTimeInterval: 1)
        try DemoApp.openEveryRow(in: page, of: app, named: "the senses page", atLeast: 4)
    }

    func testTheLocationAlwaysAllowSwitchCanBeTappedAndFollowsTheSystemAnswer() {
        let app = DemoApp.launch("19-senses-4-detail")
        let title = SourceText.zh("HimawariSenses", "detail.always")
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10), "the location page has no \(title) switch")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(toggle, in: app), "could not scroll to the \(title) switch")
        XCTAssertTrue(toggle.isEnabled, "the \(title) switch is greyed out while location is being collected")
        XCTAssertEqual(toggle.value as? String, "0", "the \(title) switch starts on although the system only allows location while using the app")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(toggle.value as? String, "0", "the \(title) switch turned on although the system did not allow location all the time")
        let systemAlert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        XCTAssertFalse(systemAlert.exists, "the demo page asked the system for a permission")
    }

    func testTheCalendarSwitchTurnsOnWhenTheSystemAlreadyAllowsCalendar() {
        let app = DemoApp.launch("19-senses-7-calendar-off")
        let title = SourceText.zh("HimawariSenses", "item.calendar.headline")
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10), "the calendar page has no \(title) switch")
        XCTAssertTrue(toggle.isEnabled, "the \(title) switch is greyed out")
        XCTAssertEqual(toggle.value as? String, "0", "the \(title) switch starts on")
        XCTAssertTrue(DemoApp.flip(toggle, to: "1"), "tapping the \(title) switch did not turn it on")
        XCTAssertFalse(app.alerts.firstMatch.exists, "turning the calendar switch on raised an alert")
    }

    func testTheHealthPageShowsTodayFromThePhoneThenEarlierDaysAndOnlyKindsWithData() {
        let app = DemoApp.launch("19-senses-8-health")
        let steps = app.buttons["health.kind.stepCount"].firstMatch
        XCTAssertTrue(steps.waitForExistence(timeout: 10), "the health page does not show today's steps")
        XCTAssertTrue(steps.label.contains("3,204 步"), "today's steps are not shown as read: \(steps.label)")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "从这台 iPhone 读到")).firstMatch.exists || app.switches.matching(NSPredicate(format: "label CONTAINS %@", "从这台 iPhone 读到")).firstMatch.exists, "the page does not say when it read the phone")
        XCTAssertFalse(app.buttons["health.kind.bodyMass"].firstMatch.exists, "a kind without data has a row")
        XCTAssertTrue(DemoApp.tap(steps, until: app.staticTexts["最近 7 天，单位：步"].firstMatch), "the steps page has no week of bars with its unit")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(steps.waitForExistence(timeout: 5), "the steps page does not go back")
        let day = app.buttons.matching(identifier: "health.day").firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(day, in: app), "there are no earlier days")
        XCTAssertTrue(day.label.contains("睡"), "an earlier day does not sum up its sleep: \(day.label)")
        XCTAssertTrue(DemoApp.tap(day, until: app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "静息心率")).firstMatch), "the day page does not list what was read that day")
    }

    func testTheHealthPageKeepsOlderDaysOnTheirOwnPageSoTheRestStaysWithinReach() {
        let app = DemoApp.launch("19-senses-8-health")
        let steps = app.buttons["health.kind.stepCount"].firstMatch
        XCTAssertTrue(steps.waitForExistence(timeout: 10), "the health page does not show today's steps")
        let copy = app.buttons["health.copy"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(copy, in: app, swipes: 2), "the copy kept for when the phone cannot be read is out of reach")
        let olderDays = app.buttons["health.older"].firstMatch
        XCTAssertTrue(DemoApp.scrollBackUntilOnScreen(olderDays, in: app), "the health page has no row for older days")
        attachScreenshot("health-older-row", app: app)
        let title = app.navigationBars[SourceText.zh("HimawariSenses", "health.older")].firstMatch
        XCTAssertTrue(DemoApp.tap(olderDays, until: title), "the older days page did not open")
        let days = app.buttons.matching(identifier: "health.day")
        XCTAssertTrue(days.firstMatch.waitForExistence(timeout: 5), "the older days page is empty")
        let newestOlder = days.firstMatch.label
        attachScreenshot("health-older-page", app: app)
        let last = NSPredicate { _, _ in
            app.swipeUp()
            return !app.activityIndicators.firstMatch.exists && days.count > 0
        }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: last, evaluatedWith: nil)], timeout: 20), .completed, "scrolling to the end does not finish reading the older days")
        XCTAssertFalse(days.allElementsBoundByIndex.contains { $0.label == newestOlder }, "the list did not scroll past the days that were read first")
        title.buttons.firstMatch.tap()
        XCTAssertTrue(olderDays.waitForExistence(timeout: 5), "the older days page does not go back")
    }

    func testTheCopyForWhenThePhoneCannotBeReadSaysHowOldItIsAndCanBeDeleted() {
        let app = DemoApp.launch("19-senses-9-health-off")
        let copy = app.buttons["health.copy"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 10), "a switched off health page hides the copy that is still on the server")
        XCTAssertTrue(copy.label.contains("已停在"), "the copy does not say it stopped being updated: \(copy.label)")
        XCTAssertFalse(app.buttons["health.kind.stepCount"].firstMatch.exists, "a switched off health page still shows health numbers")
        XCTAssertFalse(app.buttons["health.day"].firstMatch.exists, "a switched off health page still shows earlier days")
        let remove = app.buttons["health.copyDelete"].firstMatch
        XCTAssertTrue(DemoApp.tap(copy, until: remove), "the copy page cannot delete the copy")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "最近 30 天")).firstMatch.exists, "the copy page does not say how long it is kept")
        let confirm = app.buttons[SourceText.zh("HimawariSenses", "detail.delete")].firstMatch
        XCTAssertTrue(DemoApp.tap(remove, until: confirm), "deleting the copy does not ask first")
        confirm.tap()
        XCTAssertTrue(remove.waitForNonExistence(timeout: 5), "the copy is still there after deleting it")
        XCTAssertTrue(copy.waitForNonExistence(timeout: 5), "a switched off health page still offers a copy that was deleted")
    }

    func testTheSystemAcceptsEveryKindInOnePermissionPage() {
        let app = DemoApp.launch("19-senses-11-health-system-prompt")
        let page = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "UIA.Health.")).firstMatch
        let kinds = app.switches.element(boundBy: 5)
        let opened = NSPredicate { _, _ in page.exists || kinds.exists }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: opened, evaluatedWith: nil)], timeout: 30), .completed, "the system health permission page did not open with its list of kinds")
        XCTAssertEqual(app.state, .runningForeground, "asking for every kind closed the app")
    }

    func testTheHealthPageListsTheRoundsThatUsedHealthAndOnlyOpensOnesStillInTheConversation() {
        let app = DemoApp.launch("19-senses-10-health-used")
        let data = app.buttons["数据和应用"].firstMatch
        XCTAssertTrue(data.waitForExistence(timeout: 10), "the Himawari page did not open over the chat with its Data and Apps row")
        let health = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "健康")).firstMatch
        XCTAssertTrue(DemoApp.tap(data, until: health), "Data and Apps has no health row")
        let used = app.staticTexts[SourceText.zh("HimawariSenses", "health.used")].firstMatch
        XCTAssertTrue(DemoApp.tap(health, until: app.buttons["health.kind.stepCount"].firstMatch), "the health page did not open")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(used, in: app), "the Where it was used section cannot be scrolled to")
        let asked = SourceText.zh("HimawariSenses", "demo.healthUsedAsked")
        let gone = SourceText.zh("HimawariSenses", "demo.healthUsedGone")
        let opening = app.buttons.matching(identifier: "health.used")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(opening.firstMatch, in: app), "no used row can be opened")
        XCTAssertEqual(opening.count, 1, "a used row whose message is not in the conversation can still be tapped")
        XCTAssertTrue(opening.firstMatch.label.contains(asked), "the row that opens does not quote what was asked")
        let any = app.descendants(matching: .any)
        XCTAssertTrue(any.matching(NSPredicate(format: "label CONTAINS %@", gone)).firstMatch.exists, "a round whose message is gone is not listed")
        XCTAssertTrue(any.matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariSenses", "health.usedNoWords"))).firstMatch.exists, "a round that left no conversation is not listed")
        opening.firstMatch.tap()
        XCTAssertTrue(used.waitForNonExistence(timeout: 5), "tapping a used row did not close the settings")
        let bubble = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", asked)).firstMatch
        let shown = NSPredicate { _, _ in DemoApp.onScreen(bubble, in: app) }
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: shown, evaluatedWith: nil)], timeout: 5), .completed, "the chat did not scroll to the message of that round")
    }
}
