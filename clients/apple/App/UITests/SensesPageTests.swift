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

    func testTheHealthPageListsOneLinePerDayThatOpensItsSleepAndActivity() {
        let app = DemoApp.launch("19-senses-8-health")
        let known = app.staticTexts[SourceText.zh("HimawariSenses", "health.known")].firstMatch
        XCTAssertTrue(known.waitForExistence(timeout: 10), "the health page has no list of what Himawari knows")
        let latest = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "最近一次读到")).firstMatch
        XCTAssertTrue(latest.exists, "the health switch does not say when it last read data")
        let days = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "步"))
        XCTAssertEqual(days.count, 4, "the health page does not show one line per demo day")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "最近 ")).matching(NSPredicate(format: "label CONTAINS %@", "没读到睡眠")).firstMatch.exists, "the missing sleep hint shows although sleep was read every day")
        days.element(boundBy: 0).tap()
        XCTAssertTrue(app.staticTexts[SourceText.zh("HimawariSenses", "health.bedAt")].firstMatch.waitForExistence(timeout: 5), "the day page shows no bedtime")
        XCTAssertTrue(app.staticTexts[SourceText.zh("HimawariSenses", "health.steps")].firstMatch.exists, "the day page shows no steps")
        XCTAssertTrue(app.staticTexts[SourceText.zh("HimawariSenses", "health.resting")].firstMatch.exists, "the day page shows no resting heart rate")
    }

    func testTheHealthPageWarnsWhenNoSleepWasReadForDaysAndOffersSettings() {
        let app = DemoApp.launch("19-senses-9-health-sleep-missing")
        let hint = app.staticTexts["最近 3 天没读到睡眠"].firstMatch
        XCTAssertTrue(hint.waitForExistence(timeout: 10), "the health page does not say sleep has been missing for 3 days")
        XCTAssertTrue(app.buttons[SourceText.zh("HimawariSenses", "health.openSettings")].firstMatch.exists, "the missing sleep hint has no way to open iPhone Settings")
        let first = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "步")).element(boundBy: 0)
        XCTAssertTrue(first.exists, "the health page lists no days")
        first.tap()
        XCTAssertTrue(app.staticTexts[SourceText.zh("HimawariSenses", "health.steps")].firstMatch.waitForExistence(timeout: 5), "the day page shows no steps")
        XCTAssertFalse(app.staticTexts[SourceText.zh("HimawariSenses", "health.bedAt")].firstMatch.exists, "a day without sleep still shows a sleep section")
    }
}
