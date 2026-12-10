import UIKit
import XCTest

@MainActor
final class SettingsPagesTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testEveryRowOnTheHimawariPageOpensAPageYouCanGoBackFrom() throws {
        let app = DemoApp.launch("next-3-her")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the Himawari page has no list")
        Thread.sleep(forTimeInterval: 1)
        try DemoApp.openEveryRow(in: page, of: app, named: "the Himawari page", atLeast: 8)
    }

    func testTheHimawariPageShowsItsEntriesAndNoOldOnes() throws {
        let app = DemoApp.launch("next-3-her")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the Himawari page has no list")
        for title in ["照片和文件", "定时提醒", "个性化", "通知", "语音", "数据和应用", "不用再问", "你的数据", "设备", "关于"] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.buttons[title].firstMatch, in: app), "\(title) is missing from the Himawari page")
        }
        for gone in ["评测", "隐私", "设置", "Himawari 知道的", "Himawari 能替你做的", "同意过的事", "保险箱", "文件", "后台办事"] {
            XCTAssertFalse(page.buttons[gone].exists, "\(gone) is still on the Himawari page")
            XCTAssertFalse(page.staticTexts[gone].exists, "\(gone) is still on the Himawari page")
        }
    }

    func testEveryRowOnTheHimawariSubpagesOpensAPageYouCanGoBackFrom() throws {
        let pages: [(scene: String, name: String, atLeast: Int)] = [
            ("next-3-her-personalization", "Personalization", 5),
            ("next-3-her-data", "Data and Apps", 2),
            ("next-3-her-your-data", "Your Data", 2),
        ]
        for entry in pages {
            let app = DemoApp.launch(entry.scene)
            let page = app.collectionViews.firstMatch
            XCTAssertTrue(page.waitForExistence(timeout: 10), "\(entry.name) has no list")
            Thread.sleep(forTimeInterval: 1)
            try DemoApp.openEveryRow(in: page, of: app, named: entry.name, atLeast: entry.atLeast)
            app.terminate()
        }
    }

    func testTheAppearanceChoiceStartsOnSystemAndOnlyTheTappedChoiceIsSelected() throws {
        let app = DemoApp.launch("next-14-her-appearance")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the appearance page has no list")
        let system = page.buttons["跟随系统"]
        let dark = page.buttons["深色"]
        XCTAssertTrue(system.waitForExistence(timeout: 5), "the appearance page has no System choice")
        XCTAssertTrue(system.isSelected, "System is not the default appearance")
        XCTAssertFalse(dark.isSelected, "Dark is selected before anyone tapped it")
        dark.tap()
        XCTAssertTrue(dark.isSelected, "tapping Dark did not select it")
        XCTAssertFalse(system.isSelected, "System stayed selected after choosing Dark")
        system.tap()
        XCTAssertTrue(system.isSelected, "tapping System did not select it again")
    }

    func testTheBubbleColorChoiceStartsOnDefaultAndOnlyTheTappedColorIsSelected() throws {
        let app = DemoApp.launch("next-14-her-bubble-color")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the bubble color page has no list")
        let standard = page.buttons["默认"]
        let ocean = page.buttons["海蓝"]
        XCTAssertTrue(standard.waitForExistence(timeout: 5), "the bubble color page has no Default choice")
        XCTAssertTrue(standard.isSelected, "Default is not the default bubble color")
        XCTAssertFalse(ocean.isSelected, "Ocean is selected before anyone tapped it")
        ocean.tap()
        XCTAssertTrue(ocean.isSelected, "tapping Ocean did not select it")
        XCTAssertFalse(standard.isSelected, "Default stayed selected after choosing Ocean")
        standard.tap()
        XCTAssertTrue(standard.isSelected, "tapping Default did not select it again")
    }

    func testTheFilesListShowsOneRowPerFileWithItsVersionOnlyWhenThereAreSeveral() throws {
        let app = DemoApp.launch("next-15-her-files")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        for name in ["beihai_pdf_v2.py", "peashooter.html", "notes.txt"] {
            let rows = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", name))
            XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5), "\(name) has no row")
            XCTAssertEqual(rows.count, 1, "\(name) takes \(rows.count) rows")
        }
        let several = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "beihai_pdf_v2.py")).firstMatch
        XCTAssertTrue(several.label.contains("第 6 版"), "the six-version file does not say which version it shows: \(several.label)")
        let single = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "notes.txt")).firstMatch
        XCTAssertFalse(single.label.contains("第"), "a one-version file shows a version number: \(single.label)")
    }

    func testTheModelPageMarksOnlyTheChosenModelAndMovesTheMarkOnTap() throws {
        let app = DemoApp.launch("next-10-her-model")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the model page has no list")
        func row(_ name: String) -> XCUIElement {
            page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        }
        let saved = row("DeepSeek V4.1 Flash")
        let other = row("GLM 5.3 Flash")
        XCTAssertTrue(saved.waitForExistence(timeout: 5), "the model page has no row for the saved model")
        XCTAssertTrue(other.exists, "the model page has no row for another model")
        XCTAssertTrue(saved.isSelected, "the saved model is not marked as chosen")
        XCTAssertFalse(other.isSelected, "a model that was not chosen is marked as chosen")
        other.tap()
        XCTAssertTrue(other.isSelected, "tapping a model did not mark it as chosen")
        XCTAssertFalse(saved.isSelected, "the old model stayed marked after choosing another")
    }

    func testTheVoicePageListsListeningAndTheVoiceprintAndAsksBeforeDeletingIt() throws {
        let app = DemoApp.launch("next-3-her-voice")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the voice page has no list")
        XCTAssertTrue(page.switches["一直听着"].waitForExistence(timeout: 5), "the voice page has no keep-listening switch")
        let voiceprint = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "我的声纹")).firstMatch
        XCTAssertTrue(voiceprint.waitForExistence(timeout: 5), "the voice page has no voiceprint row")
        voiceprint.tap()
        XCTAssertTrue(app.staticTexts["删掉我的声纹？"].waitForExistence(timeout: 5), "tapping a recorded voiceprint did not ask before deleting it")
    }

    func testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSize() throws {
        let scenes = try SourceText.cases(of: "ManageDemoScreen", in: "Sources/HimawariManage/ManageDemo.swift")
        XCTAssertGreaterThan(scenes.count, 10, "found only \(scenes.count) settings pages in ManageDemo.swift")
        for scene in scenes {
            let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
            Thread.sleep(forTimeInterval: 1)
            let window = app.windows.firstMatch.frame
            let texts = try DemoApp.nodes(of: .staticText, in: app)
            let counts = Dictionary(grouping: texts, by: { $0.label }).mapValues(\.count)
            let below = texts.filter { counts[$0.label] == 1 && $0.frame.maxY > window.maxY + 1 }
            guard let last = below.max(by: { $0.frame.maxY < $1.frame.maxY }) else {
                print("UI_SCROLL_FITS \(scene)")
                app.terminate()
                continue
            }
            let target = app.staticTexts[last.label].firstMatch
            XCTAssertTrue(
                DemoApp.scrollUntilOnScreen(target, in: app, swipes: 12),
                "\(scene): \"\(last.label)\" sits below the screen and swiping up never brought it into view"
            )
            print("UI_SCROLL_REACHED \(scene)")
            app.terminate()
        }
    }

    func testRecentTidyUpsOpenABatchWithItsUndoAndThePlainMemoryPageHasNone() {
        let app = DemoApp.launch("next-13-memory-tidy-ups")
        XCTAssertTrue(app.staticTexts["最近的整理"].firstMatch.waitForExistence(timeout: 10), "the memory page has no recent tidy-ups group")
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "顺带改了 2 条")).firstMatch
        XCTAssertTrue(row.exists, "the cascade batch is not listed")
        row.tap()
        let undo = app.buttons["撤回这一批"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(undo, in: app), "the batch page has no undo")
        XCTAssertTrue(app.staticTexts["拿不准，没动"].firstMatch.exists, "the batch page does not separate what it was unsure about")
        app.terminate()
        let plain = DemoApp.launch("05-memory")
        XCTAssertTrue(plain.navigationBars.firstMatch.waitForExistence(timeout: 10), "the memory page did not show")
        XCTAssertFalse(plain.staticTexts["最近的整理"].firstMatch.exists, "a memory page without batches shows the recent tidy-ups group")
    }

    func testTheDeveloperEntryShowsOnlyWhenTheServerAnswersAndOpensTheOverviewAndStatus() {
        let app = DemoApp.launch("next-3-her")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the Himawari page has no list")
        let entry = page.buttons["开发者"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(entry, in: app), "an operator instance shows no developer entry")
        entry.tap()
        XCTAssertTrue(app.staticTexts["要处理 3"].firstMatch.waitForExistence(timeout: 10), "the developer page shows nothing to fix")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }
        XCTAssertTrue(line("2 / 46 轮").exists, "the failed runs are not shown")
        XCTAssertTrue(app.buttons["7 天"].firstMatch.exists, "the developer page has no time range")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(line("本该命中没命中 19 次"), in: app), "the cache line does not say how many misses were avoidable")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(line("所有轮次"), in: app), "the developer page has no line for all runs")
        let status = app.buttons["服务器状态"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(status, in: app), "the developer page has no server status row")
        XCTAssertFalse(app.buttons["后台办事"].exists, "the developer page still links to the removed background work settings")
        status.tap()
        XCTAssertTrue(app.staticTexts["一切正常"].firstMatch.waitForExistence(timeout: 10), "the server status page did not open from the developer page")
        app.terminate()

        let owner = DemoApp.launch("next-14-her-no-developer")
        let ownerPage = owner.collectionViews.firstMatch
        XCTAssertTrue(ownerPage.waitForExistence(timeout: 10), "the Himawari page has no list")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(ownerPage.buttons["关于"].firstMatch, in: owner), "the about entry is missing")
        XCTAssertFalse(ownerPage.buttons["开发者"].exists, "an instance without the developer operation shows the developer entry")
        ownerPage.buttons["关于"].firstMatch.tap()
        XCTAssertTrue(owner.staticTexts["服务"].firstMatch.waitForExistence(timeout: 10), "the about page has no one-line service status")
        XCTAssertFalse(owner.buttons["服务器状态"].exists, "the about page still links to the full server status")
    }
    func testTheAboutPageListsWhatChangedEachDayInPlainWords() throws {
        let app = DemoApp.launch("next-14-her-no-developer")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the Himawari page has no list")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.buttons["关于"].firstMatch, in: app), "the about entry is missing")
        page.buttons["关于"].firstMatch.tap()
        let row = app.buttons["更新内容"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the about page has no what's-new row")
        row.tap()
        XCTAssertTrue(app.staticTexts["12月10日"].firstMatch.waitForExistence(timeout: 10), "the what's-new page has no day heading")
        XCTAssertTrue(app.staticTexts["健康页重做，每天只给一条摘要"].firstMatch.exists, "a bundled note is not shown")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'feat' OR label BEGINSWITH 'fix'")).firstMatch.exists, "a commit-style line reached the what's-new page")
    }
}
