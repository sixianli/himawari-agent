import UIKit
import XCTest

@MainActor
final class SensesPageTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testEveryRowOnDataAndAppsWithTheSensesOpensAPageYouCanGoBackFrom() throws {
        let app = DemoApp.launch("19-senses-1-overview")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "Data and Apps has no list")
        Thread.sleep(forTimeInterval: 1)
        try DemoApp.openEveryRow(in: page, of: app, named: "Data and Apps", atLeast: 10)
    }

    func testSharingAndSafariAreUnderAbout() {
        let app = DemoApp.launch("19-senses-1-overview")
        let back = app.navigationBars.buttons.firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10), "Data and Apps has no way back")
        let about = app.buttons["关于"].firstMatch
        back.tap()
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(about, in: app), "the settings page has no about entry")
        about.tap()
        XCTAssertTrue(app.staticTexts["把东西交给 Himawari"].firstMatch.waitForExistence(timeout: 10), "the about page does not list the ways to hand things over")
        let share = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "分享")).firstMatch
        XCTAssertTrue(share.exists, "sharing is not under about")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Safari")).firstMatch.exists, "Safari is not under about")
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", SourceText.zh("HimawariShare", "share.toggle"))).firstMatch
        XCTAssertTrue(DemoApp.tap(share, until: toggle), "the sharing row opens no page")
    }

    private func openLocationPage() -> (app: XCUIApplication, page: XCUIElement) {
        let app = DemoApp.launch("19-senses-4-detail")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the location page has no list")
        return (app, page)
    }

    private func row(_ name: String, in page: XCUIElement) -> XCUIElement {
        page.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    func testRecordingWhenTheAppIsClosedFollowsTheSystemAnswer() {
        let (app, _) = openLocationPage()
        let background = app.buttons["places-background"]
        let refused = SourceText.zh("HimawariSenses", "places.notAlways")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(background, in: app), "the location page has no row for recording when the app is closed")
        XCTAssertTrue(background.label.contains(refused), "the row does not say that the system refuses: \(background.label)")
        background.tap()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(background.label.contains(refused), "the row says allowed although the system did not allow location all the time")
        let systemAlert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        XCTAssertFalse(systemAlert.exists, "the demo page asked the system for a permission")
    }

    func testTheLocationPageShowsTheMapAndEveryPlaceOfTheDayOnceWithTheLocalTime() {
        let (app, page) = openLocationPage()
        XCTAssertTrue(app.descendants(matching: .any)["places-map"].waitForExistence(timeout: 10), "the location page has no map")
        XCTAssertTrue(page.staticTexts["今天，4 个地方"].exists, "the heading does not count the places listed")
        for name in ["大阪站", "关西机场", "桃园机场", "台北 101"] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(row(name, in: page), in: app), "\(name) is not listed")
            XCTAssertEqual(page.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).count, 1, "\(name) is listed more than once")
        }
        XCTAssertTrue(row("关西机场", in: page).label.contains(SourceText.zh("HimawariSenses", "places.departureMissing")), "a visit without a departure does not say so")
        XCTAssertFalse(row("桃园机场", in: page).label.contains(SourceText.zh("HimawariSenses", "places.departureMissing")), "a visit with a departure says it is missing")
        XCTAssertTrue(row("桃园机场", in: page).label.contains("10:50"), "the row does not show the local arrival time: \(row("桃园机场", in: page).label)")
    }

    func testAPlaceIsRenamedAndDeletedFromItsOwnPage() {
        let (app, page) = openLocationPage()
        let station = row("大阪站", in: page)
        let rename = app.buttons[SourceText.zh("HimawariSenses", "places.rename")]
        XCTAssertTrue(DemoApp.tap(station, until: rename), "tapping a place opens nothing")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "样例町")).firstMatch.waitForExistence(timeout: 5), "the page of a place shows no address")
        rename.tap()
        let field = app.alerts.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "renaming shows no text field")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4) + "Office")
        app.alerts.buttons[SourceText.zh("HimawariSenses", "detail.save")].tap()
        XCTAssertTrue(app.navigationBars["Office"].waitForExistence(timeout: 5), "the page keeps the old name")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(row("Office", in: page).waitForExistence(timeout: 5), "the list keeps the old name")
        XCTAssertFalse(station.exists, "the old name is still listed")

        let remove = app.buttons[SourceText.zh("HimawariSenses", "places.deleteOne")]
        XCTAssertTrue(DemoApp.tap(row("关西机场", in: page), until: remove), "the page of a place has no way to delete the visit")
        remove.tap()
        let confirm = app.buttons[SourceText.zh("HimawariSenses", "detail.delete")].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "deleting a visit does not ask first")
        confirm.tap()
        XCTAssertTrue(remove.waitForNonExistence(timeout: 5), "deleting a visit does not return to the list")
        XCTAssertTrue(page.staticTexts["今天，3 个地方"].waitForExistence(timeout: 5), "the heading still counts the deleted visit")
        XCTAssertFalse(row("关西机场", in: page).exists, "the deleted visit is still listed")
        XCTAssertTrue(row("桃园机场", in: page).exists, "deleting one visit removed another one")
    }

    func testEarlierDaysCountWhatTheirPagesList() {
        let (app, _) = openLocationPage()
        let past = app.descendants(matching: .any)["places-past"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(past, in: app), "the location page has no earlier days")
        let days = app.buttons.matching(identifier: "place-day")
        XCTAssertTrue(DemoApp.tap(past, until: days.firstMatch), "earlier days shows no day")
        XCTAssertEqual(days.count, 3, "a day without records is listed, or one with records is missing")
        XCTAssertTrue(days.firstMatch.label.contains("2 个地方"), "the day does not say how many places it has: \(days.firstMatch.label)")
        let rows = app.buttons.matching(identifier: "place-row")
        let castle = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "大阪城")).firstMatch
        XCTAssertTrue(DemoApp.tap(days.firstMatch, until: castle), "the day opens no list of places")
        XCTAssertEqual(rows.count, 2, "the day lists another number of places than it says")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "台北 101")).firstMatch.exists, "an earlier day lists a place of today")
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
        XCTAssertTrue(DemoApp.tap(days.element(boundBy: 0), until: app.staticTexts[SourceText.zh("HimawariSenses", "health.bedAt")].firstMatch), "the day page shows no bedtime")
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
        XCTAssertTrue(DemoApp.tap(first, until: app.staticTexts[SourceText.zh("HimawariSenses", "health.steps")].firstMatch), "the day page shows no steps")
        XCTAssertFalse(app.staticTexts[SourceText.zh("HimawariSenses", "health.bedAt")].firstMatch.exists, "a day without sleep still shows a sleep section")
    }

    func testTheHealthPageListsTheRoundsThatUsedHealthAndOnlyOpensOnesStillInTheConversation() {
        let app = DemoApp.launch("19-senses-10-health-used")
        let settings = app.buttons["设置"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "the Himawari page did not open over the chat with its Settings row")
        let data = app.buttons["数据和应用"].firstMatch
        XCTAssertTrue(DemoApp.tap(settings, until: data), "the settings page has no Data and Apps row")
        let health = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "健康")).firstMatch
        XCTAssertTrue(DemoApp.tap(data, until: health), "Data and Apps has no health row")
        let used = app.staticTexts[SourceText.zh("HimawariSenses", "health.used")].firstMatch
        XCTAssertTrue(DemoApp.tap(health, until: used), "the health page has no Where it was used section")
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
