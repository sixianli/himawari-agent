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
        try DemoApp.openEveryRow(in: page, of: app, named: "the Himawari page", atLeast: 5)
    }

    func testTheHimawariPageShowsItsEntriesAndNoOldOnes() throws {
        let app = DemoApp.launch("next-3-her")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the Himawari page has no list")
        let bottom = app.windows.firstMatch.frame.maxY
        for title in ["Soul", "记忆", "技能", "照片和文件", "Himawari 的邮箱", "设置"] {
            let row = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 5), "\(title) is missing from the Himawari page")
            XCTAssertTrue(row.isHittable && row.frame.maxY <= bottom, "\(title) cannot be seen without scrolling the Himawari page: \(row.frame), the screen ends at \(bottom)")
        }
        XCTAssertTrue(app.descendants(matching: .any)["her.portrait.working"].firstMatch.exists, "the Himawari page does not start with Himawari at work")
        for gone in ["等你同意", "任务", "接下来", "以前的", "全部任务", "做过的事", "定时提醒", "开发者", "个性化", "通知", "语音", "数据和应用", "不用再问", "你的数据", "设备", "关于", "评测", "隐私", "同意过的事", "保险箱", "文件", "后台办事"] {
            XCTAssertFalse(page.buttons[gone].exists, "\(gone) is still on the Himawari page")
            XCTAssertFalse(page.staticTexts[gone].exists, "\(gone) is still on the Himawari page")
        }
        app.terminate()

        let quiet = DemoApp.launch("next-14-her-no-developer")
        let quietPage = quiet.collectionViews.firstMatch
        XCTAssertTrue(quietPage.waitForExistence(timeout: 10), "the Himawari page has no list")
        XCTAssertTrue(quiet.descendants(matching: .any)["her.portrait.idle"].firstMatch.waitForExistence(timeout: 5), "Himawari does not rest when nothing is running")
    }

    func testTheSettingsPageHoldsTheRarelyChangedEntries() throws {
        let app = DemoApp.launch("next-3-her-settings")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the settings page has no list")
        XCTAssertTrue(page.staticTexts["安全和隐私"].firstMatch.waitForExistence(timeout: 5), "the settings page has no safety and privacy heading")
        for title in ["个性化", "通知", "语音", "数据和应用", "不用再问", "你的数据", "设备", "关于", "开发者"] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.buttons[title].firstMatch, in: app), "\(title) is missing from the settings page")
        }
        XCTAssertGreaterThan(page.buttons["开发者"].firstMatch.frame.minY, page.buttons["关于"].firstMatch.frame.minY, "the developer entry is not the last row of settings")
        for elsewhere in ["记忆", "照片和文件", "接下来", "以前的"] {
            XCTAssertFalse(page.buttons[elsewhere].exists, "\(elsewhere) belongs to the Himawari page, not to settings")
        }
    }

    func testEveryRowOnTheHimawariSubpagesOpensAPageYouCanGoBackFrom() throws {
        let pages: [(scene: String, name: String, atLeast: Int)] = [
            ("next-3-her-settings", "Settings", 9),
            ("next-3-her-personalization", "Personalization", 4),
            ("next-3-her-data", "Data and Apps", 7),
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

    func testDataAndAppsSaysOnEveryRowWhatHimawariMayDoWithIt() throws {
        let app = DemoApp.launch("19-senses-1-overview")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "Data and Apps has no list")
        let expected = [
            ("日历", "只能看"), ("提醒事项", "能看能改"), ("健康", "只能看"), ("位置", "只能看"),
            ("Gmail", "能看、能发"), ("GitHub", "能看能改"), ("Linear", "授权失效，要重新连接"),
        ]
        for (name, access) in expected {
            let row = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "\(name) is not listed")
            XCTAssertTrue(row.label.contains(access), "\(name) does not say \(access): \(row.label)")
        }
        for name in ["通讯录", "照片", "剪贴板"] {
            let row = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "\(name) is not listed")
            XCTAssertFalse(row.label.contains("能看") || row.label.contains("能改"), "\(name) is off or refused by iPhone but says Himawari may use it: \(row.label)")
        }
        for moved in ["分享", "Safari"] {
            XCTAssertFalse(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", moved)).firstMatch.exists, "\(moved) is still on Data and Apps")
        }
    }

    func testConnectingAnAgentShowsTheAddressAndSaysWhenItWasCopied() throws {
        let app = DemoApp.launch("next-3-her-connect-agent")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "https://himawari.example/api/mcp/v1")).firstMatch.waitForExistence(timeout: 10), "the page shows no address to copy")
        for step in ["第 1 步", "第 2 步", "第 3 步"] {
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", step)).firstMatch.exists, "\(step) is missing")
        }
        XCTAssertFalse(app.buttons["已复制"].exists, "the page says copied before anything was copied")
        app.buttons["复制"].firstMatch.tap()
        XCTAssertTrue(app.buttons["已复制"].firstMatch.waitForExistence(timeout: 5), "copying the address shows nothing")
    }

    func testTheAppPagesNeverOfferWhatIsAlreadyGrantedAndSayWhatDisconnectingDoes() throws {
        let gmail = DemoApp.launch("next-3-her-gmail")
        let disconnect = gmail.buttons["断开 Gmail"].firstMatch
        XCTAssertTrue(disconnect.waitForExistence(timeout: 10), "the Gmail page has no way to disconnect")
        XCTAssertTrue(gmail.buttons["添加邮箱账号"].firstMatch.exists, "the Gmail page has no way to add an account: \(gmail.buttons.allElementsBoundByIndex.map(\.label))")
        let account = gmail.buttons.matching(NSPredicate(format: "label == %@ AND value CONTAINS %@", "邮箱账号", "demo@example.com")).firstMatch
        XCTAssertTrue(account.exists, "the account row does not say what it is before reading the address")
        XCTAssertFalse(gmail.buttons["授权发邮件"].exists, "the Gmail page asks for sending although sending is already granted")
        disconnect.tap()
        XCTAssertTrue(gmail.sheets.firstMatch.waitForExistence(timeout: 5) || gmail.popovers.firstMatch.exists, "disconnecting does not ask first")
        gmail.terminate()

        let app = DemoApp.launch("next-3-her-app")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "能看能改")).firstMatch.waitForExistence(timeout: 10), "the app page does not say what Himawari may do")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "移除")).firstMatch.exists, "a built-in app offers to be removed")
    }

    func testAppsNotConnectedYetAreOnlyUnderAddAppAndTheURLFormComesAfterThem() throws {
        let data = DemoApp.launch("next-3-her-data")
        let page = data.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the data page has no list")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.buttons["添加应用"].firstMatch, in: data), "the data page cannot add an app")
        XCTAssertFalse(page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Google 云端硬盘")).firstMatch.exists, "an app that is not connected is listed as one of yours")
        data.terminate()

        let app = DemoApp.launch("next-20-her-offered-apps")
        let drive = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Google 云端硬盘")).firstMatch
        XCTAssertTrue(drive.waitForExistence(timeout: 10), "the ready app is not offered")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "GitHub")).firstMatch.exists, "a connected app is offered again")
        let byURL = app.buttons["填网址添加"].firstMatch
        XCTAssertTrue(byURL.exists, "there is no way to add an app by its URL")
        XCTAssertGreaterThan(byURL.frame.minY, drive.frame.minY, "the URL form comes before the ready apps")
        byURL.tap()
        XCTAssertTrue(app.textFields["网址"].firstMatch.waitForExistence(timeout: 10), "adding by URL opens no form")
    }

    func testALostAnswerIsNotCalledAFailedConnection() throws {
        let app = DemoApp.launch("next-28-her-app-unheard")
        XCTAssertTrue(app.alerts["还不知道 Notion 接没接上"].waitForExistence(timeout: 10), "a lost answer does not say that the outcome is unknown")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "没连上")).firstMatch.exists, "a lost answer is called a failed connection")
    }

    func testAnAppThatNeedsItsOwnClientShowsTheCallbackAndWaitsForTheID() throws {
        let app = DemoApp.launch("next-20-her-app-client")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "https://himawari.example/api/connections/v1/callback")).firstMatch.waitForExistence(timeout: 10), "the page shows no callback address")
        XCTAssertFalse(app.buttons["已复制"].exists, "the page says copied before anything was copied")
        app.buttons["复制"].firstMatch.tap()
        XCTAssertTrue(app.buttons["已复制"].firstMatch.waitForExistence(timeout: 5), "copying the address shows nothing")
        let connect = app.buttons["连接 Google 云端硬盘"].firstMatch
        XCTAssertTrue(connect.exists, "there is no way to go on")
        XCTAssertFalse(connect.isEnabled, "it can go on without an ID")
        let id = app.textFields["客户端编号（Client ID）"].firstMatch
        id.tap()
        id.typeText("demo-id")
        XCTAssertTrue(connect.isEnabled, "the ID is there and the button is still off")
    }

    func testConnectingLineWaitsForBothValuesAndAConnectedOneShowsWhatIsLeft() throws {
        let app = DemoApp.launch("next-3-her-data")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the data page has no list")
        let row = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "LINE")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "the data page has no LINE row")
        attachScreenshot("聊天软件那一组，LINE 是自己的图标", app: app)
        row.tap()
        let open = app.buttons["打开 LINE"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "the LINE page has no button that opens LINE")
        XCTAssertFalse(open.isEnabled, "LINE can be opened before anything was pasted")
        let channel = app.textFields["Channel ID"].firstMatch
        channel.tap()
        channel.typeText("2008887771")
        XCTAssertFalse(open.isEnabled, "one of the two values is enough to go on")
        let secret = app.secureTextFields["Channel secret"].firstMatch
        secret.tap()
        secret.typeText("a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1")
        XCTAssertTrue(open.isEnabled, "both values are there and the button is still off")
        XCTAssertFalse(app.buttons["断开"].exists, "an app that is not connected offers to disconnect")
        app.terminate()

        let connected = DemoApp.launch("next-20-her-chat-app")
        XCTAssertTrue(connected.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "200 条", "200 条")).firstMatch.waitForExistence(timeout: 10), "the connected page does not say how many messages are left")
        XCTAssertTrue(connected.buttons["打开对话"].firstMatch.exists, "the connected page cannot open the chat")
        XCTAssertFalse(connected.secureTextFields.firstMatch.exists, "a connected app still asks for its secret")
        connected.buttons["断开"].firstMatch.tap()
        XCTAssertTrue(connected.staticTexts["断开 LINE"].firstMatch.waitForExistence(timeout: 5), "disconnecting does not ask first")
    }

    func testExportingPacksEverythingThenOffersToSaveItOrDeleteItFromTheServer() throws {
        let app = DemoApp.launch("next-20-her-export")
        let start = app.buttons["导出"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 10), "the export page has no export button")
        XCTAssertFalse(app.buttons["存到文件"].exists, "there is something to save before anything was packed")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "不含密码和密钥")).firstMatch.exists, "the page does not say passwords are left out")
        start.tap()
        let packing = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "正在打包")).firstMatch
        XCTAssertTrue(packing.waitForExistence(timeout: 5), "tapping export does not show that it is packing")
        XCTAssertFalse(app.buttons["存到文件"].exists, "an unfinished package can be saved")
        let save = app.buttons["存到文件"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 15), "a finished package cannot be saved")
        for name in ["打开看.html", "聊天", "照片和文件", "做过的事", "技能", "Himawari 的邮箱", "记忆和规则", "没放进去的"] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.staticTexts[name].firstMatch, in: app), "\(name) is not listed in the package")
        }
        let remove = app.buttons["现在就从服务器删掉"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(remove, in: app), "the package cannot be deleted from the server")
        remove.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 5), "deleting the package does not go back to the start")
        XCTAssertFalse(save.exists, "a deleted package can still be saved")
    }

    func testSavingAPackageDownloadsItAndPutsItWhereTheOwnerChooses() throws {
        let app = DemoApp.launch("next-20-her-export-ready")
        let save = app.buttons["存到文件"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10), "a finished package cannot be saved")
        XCTAssertFalse(app.staticTexts["已存到文件"].exists, "the page says saved before anything was saved")
        save.tap()
        let place = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"].firstMatch
        XCTAssertTrue(place.waitForExistence(timeout: 20), "saving does not ask where to put the file")
        let confirm = place.buttons.matching(NSPredicate(format: "label IN %@", ["保存", "存储", "Save"])).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "the chosen place has no save button")
        confirm.tap()
        XCTAssertTrue(app.staticTexts["已存到文件"].firstMatch.waitForExistence(timeout: 20), "the page does not say the file was saved")
    }

    func testAFailedExportSaysWhyAndCanStartAgain() throws {
        let app = DemoApp.launch("next-20-her-export-failed")
        XCTAssertTrue(app.staticTexts["服务器上的空间不够，打不下这个包。"].firstMatch.waitForExistence(timeout: 10), "a failed export does not say why")
        XCTAssertTrue(app.buttons["导出"].firstMatch.exists, "a failed export cannot be started again")
        XCTAssertFalse(app.buttons["存到文件"].exists, "a failed export offers a file")
    }

    func testDeletingTheAccountSaysWhatGoesWhenAndLetsYouExportFirst() {
        let app = DemoApp.launch("next-22-her-delete-account")
        let what = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "全部删掉")).firstMatch
        XCTAssertTrue(what.waitForExistence(timeout: 10), "the page does not say what is deleted")
        for line in ["只剩一份上锁的备份，Himawari 没法提前删，最迟", "已经发出去的邮件、建好的日程不会撤回"] {
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", line)).firstMatch.exists, "the page does not say \(line)")
        }
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "备份也在那天一起删")).firstMatch.exists, "the page promises the locked backup goes the same day")
        let delete = app.buttons["删除账号"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(delete, in: app), "the account cannot be deleted")
        app.buttons["先导出一份"].firstMatch.tap()
        XCTAssertTrue(app.buttons["导出"].firstMatch.waitForExistence(timeout: 5), "exporting first does not open the export page")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(what.waitForExistence(timeout: 5), "going back from the export does not return to deleting the account")
    }

    func testATrashedChatCanBePutBackOrDeletedForGoodAndLeavesTheList() {
        for action in ["放回", "现在彻底删除"] {
            let app = DemoApp.launch("next-21-her-chat-trash")
            let first = trashRow("2 轮", in: app)
            let second = trashRow("5 轮", in: app)
            XCTAssertTrue(first.waitForExistence(timeout: 10), "the trash does not list the newest deletion")
            XCTAssertTrue(second.exists, "the trash does not list the older deletion")
            XCTAssertTrue(first.label.contains("还剩 7 天"), "the row does not say how long is left, it reads \(first.label)")
            first.tap()
            let button = app.buttons[action].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 5), "\(action) is not offered")
            for detail in ["2 轮", "2 条", "1 个", "7 天后彻底删除，备份里最多再留 30 天。"] {
                XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", detail)).firstMatch.exists || trashRow(detail, in: app).exists, "the page does not show \(detail)")
            }
            button.tap()
            XCTAssertTrue(second.waitForExistence(timeout: 5), "\(action) did not go back to the list")
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !first.exists }, "\(action) left the deletion in the list")
            app.terminate()
        }
    }

    func testAnEmptyTrashSaysSoAndOffersNothingToPutBack() {
        let app = DemoApp.launch("next-21-her-chat-trash-empty")
        XCTAssertTrue(app.staticTexts["回收站是空的"].firstMatch.waitForExistence(timeout: 10), "an empty trash does not say so")
        XCTAssertFalse(trashRow("轮", in: app).exists, "an empty trash lists something")
        app.terminate()
        let trashed = DemoApp.launch("next-21-her-trashed-chat")
        XCTAssertTrue(trashed.buttons["放回"].firstMatch.waitForExistence(timeout: 10), "a trashed chat cannot be put back")
        XCTAssertFalse(trashed.staticTexts["回收站是空的"].exists, "a trashed chat says the trash is empty")
    }

    func testTwoDeletionsFromTheSameDayCanBeToldApartInTheTrash() {
        let app = DemoApp.launch("next-21-her-chat-trash-real-length")
        let alike = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "删的"))
        XCTAssertTrue(alike.firstMatch.waitForExistence(timeout: 10), "deletions from the same day do not say when they were deleted")
        XCTAssertEqual(alike.count, 2, "only the two that look the same should say when")
        XCTAssertNotEqual(alike.element(boundBy: 0).label, alike.element(boundBy: 1).label)
        attachScreenshot("chat-trash-real-length", app: app)
    }

    func testChosenDaysAreDeletedTogetherAndEndUpInTheTrash() {
        let app = DemoApp.launch("next-21-her-chat-days")
        let days = app.buttons.matching(identifier: "chat.days.day")
        XCTAssertTrue(days.firstMatch.waitForExistence(timeout: 10), "the page lists no days")
        let count = days.count
        let delete = app.buttons["chat.days.delete"]
        XCTAssertFalse(delete.isEnabled, "days can be deleted before any is chosen")
        let all = app.buttons["chat.days.all"]
        all.tap()
        XCTAssertTrue(delete.label.contains("删除 \(count) 天"), "choosing all reads \(delete.label)")
        all.tap()
        XCTAssertFalse(delete.isEnabled, "nothing is chosen, yet it can be deleted")
        let first = days.element(boundBy: 0)
        let rounds = first.label
        first.tap()
        days.element(boundBy: 1).tap()
        XCTAssertTrue(first.isSelected, "the tapped day is not marked, it reads \(rounds)")
        delete.tap()
        XCTAssertTrue(app.staticTexts["删除这 2 天的聊天"].firstMatch.waitForExistence(timeout: 5), "the sheet does not name the two days")
        app.buttons["chat.deletion.confirm"].firstMatch.tap()
        XCTAssertTrue(trashRow("13 轮", in: app).waitForExistence(timeout: 5), "the two days did not go to the trash as one deletion")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["删除聊天"].firstMatch.tap()
        XCTAssertTrue(days.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(days.count, count - 2, "the deleted days are still offered")
    }

    func testNoDaysAreOfferedWhenThereIsNoChat() {
        let app = DemoApp.launch("next-21-her-chat-days-empty")
        XCTAssertTrue(app.staticTexts["没有聊天了"].firstMatch.waitForExistence(timeout: 10), "a page without chats does not say so")
        XCTAssertFalse(app.buttons["chat.days.delete"].exists, "there is nothing to delete, yet the button is there")
        XCTAssertFalse(app.buttons["chat.days.all"].exists)
    }

    private func trashRow(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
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

    func testTheFilesPageNamesFilesByTheirTitleAndKeepsWorkingFilesApart() throws {
        let app = DemoApp.launch("next-15-her-files")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        func rows(_ name: String) -> XCUIElementQuery {
            page.buttons.matching(identifier: "files.row").matching(NSPredicate(format: "label CONTAINS %@", name))
        }
        for title in ["豌豆射手", "去北海带的东西"] {
            XCTAssertTrue(rows(title).firstMatch.waitForExistence(timeout: 5), "\(title) has no row")
            XCTAssertEqual(rows(title).count, 1, "\(title) takes \(rows(title).count) rows")
        }
        for hidden in ["peashooter.html", "beihai_pdf_v2.py", "窗边的花"] {
            XCTAssertFalse(rows(hidden).firstMatch.exists, "\(hidden) shows among the finished files")
        }
        app.buttons["过程文件"].firstMatch.tap()
        XCTAssertTrue(rows("beihai_pdf_v2.py").firstMatch.waitForExistence(timeout: 5), "the script is not among the working files")
        XCTAssertFalse(rows("豌豆射手").firstMatch.exists, "a finished file shows among the working files")
        app.buttons["照片"].firstMatch.tap()
        XCTAssertTrue(page.buttons["files.photo"].firstMatch.waitForExistence(timeout: 5), "the photos have no grid")
        XCTAssertEqual(page.buttons.matching(identifier: "files.photo").count, 5, "not every photo is in the grid")
        XCTAssertFalse(rows("豌豆射手").firstMatch.exists, "a web page shows among the photos")
    }

    func testSearchingFilesLooksInEverySectionAndSaysHowManyWereFound() throws {
        let app = DemoApp.launch("next-15-her-files-photos")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        let field = app.searchFields.firstMatch
        if !field.exists { page.swipeDown() }
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the files page cannot be searched")
        field.tap()
        field.typeText("beihai")
        XCTAssertTrue(app.staticTexts["找到 1 个"].firstMatch.waitForExistence(timeout: 5), "the search does not say how many files it found")
        let found = page.buttons.matching(identifier: "files.row").firstMatch
        XCTAssertTrue(found.label.contains("过程文件"), "a found working file does not say where it lives: \(found.label)")
        field.typeText("zzz")
        XCTAssertTrue(page.buttons["files.row"].firstMatch.waitForNonExistence(timeout: 5), "a search without results still shows a file")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "找到")).firstMatch.exists, "a search without results says it found something")
    }

    func testFileInfoHoldsTheFileNameTheVersionAndTheWayBackToTheConversation() throws {
        let app = DemoApp.launch("next-15-her-file-info")
        let any = app.descendants(matching: .any)
        XCTAssertTrue(any.matching(NSPredicate(format: "label CONTAINS %@", "peashooter.html")).firstMatch.waitForExistence(timeout: 10), "the file info does not show the file name")
        XCTAssertTrue(app.buttons["在对话里找到它"].firstMatch.exists, "the file info has no way back to the conversation")
        XCTAssertTrue(app.buttons["分享"].firstMatch.exists, "the file info cannot share the file")
        let versions = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "版本和改动")).firstMatch
        XCTAssertTrue(versions.label.contains("第 2 版"), "the file info does not say which version this is: \(versions.label)")
        versions.tap()
        XCTAssertTrue(app.staticTexts["点一个版本，看它比上一版改了什么"].firstMatch.waitForExistence(timeout: 5), "the versions page did not open")
    }

    func testSharingAFileOpensTheSystemShareSheetAndClosingItReturnsToTheList() throws {
        let app = DemoApp.launch("next-15-her-files")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        let row = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "去北海带的东西")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the notes have no row")
        let share = app.buttons["分享"]
        XCTAssertTrue(DemoApp.longPress(row, for: 1.0, until: share), "the row menu has no share")
        share.tap()
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "sharing a file did not open the system share sheet")
        XCTAssertTrue(sheet.cells.firstMatch.waitForExistence(timeout: 5), "the share sheet opened empty")
        app.swipeDown(velocity: .fast)
        if sheet.exists { sheet.swipeDown(velocity: .fast) }
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5), "the share sheet did not close")
        XCTAssertTrue(row.isHittable, "after closing the share sheet the list is not usable")
    }

    func testSharingAMarkdownFileAsksPdfOrOriginalAndPdfReachesTheShareSheet() throws {
        let app = DemoApp.launch("next-15-her-files")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        let row = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "北海两日骑行")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the markdown file has no row")
        let body = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "银滩")).firstMatch
        XCTAssertTrue(DemoApp.tap(row, until: body, patience: 10), "opening the markdown file did not show what it says")
        let share = app.navigationBars.buttons["分享"]
        let asPdf = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "PDF")).firstMatch
        let asOriginal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "原文件（.md）")).firstMatch
        XCTAssertTrue(DemoApp.tap(share, until: asPdf), "sharing a markdown file did not ask for PDF")
        XCTAssertTrue(asOriginal.exists, "sharing a markdown file did not offer the original file")
        attachScreenshot("markdown share asks PDF or original", app: app)
        asPdf.tap()
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 30), "choosing PDF did not open the system share sheet")
        let pdfCaption = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS[c] %@", "LP.CaptionBar", "pdf")).firstMatch
        XCTAssertTrue(pdfCaption.waitForExistence(timeout: 10), "the share sheet is not sharing a PDF")
        attachScreenshot("markdown shared as PDF", app: app)
    }

    func testSharingAnImageGoesStraightToTheShareSheetWithoutAskingForPdf() throws {
        let app = DemoApp.launch("next-15-her-files-photos")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        let row = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "窗边的花")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the image has no row")
        let share = app.navigationBars.buttons["分享"]
        XCTAssertTrue(DemoApp.tap(row, until: share, patience: 10), "opening the image did not show the viewer")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { share.isEnabled }, "the image viewer never let the image be shared")
        share.tap()
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "sharing an image did not open the system share sheet")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "原文件")).firstMatch.exists, "sharing an image asked which format")
        attachScreenshot("image shared directly", app: app)
    }

    func testLongPressingAMarkdownRowOffersPdfOrOriginalAndOriginalReachesTheShareSheet() throws {
        let app = DemoApp.launch("next-15-her-files")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the files page has no list")
        let row = page.buttons.matching(NSPredicate(format: "label CONTAINS %@", "北海两日骑行")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the markdown file has no row")
        let share = app.buttons["分享"]
        XCTAssertTrue(DemoApp.longPress(row, for: 1.0, until: share), "the row menu has no share")
        let asOriginal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "原文件（.md）")).firstMatch
        XCTAssertTrue(DemoApp.tap(share, until: asOriginal), "sharing a markdown row did not offer PDF or the original file")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "PDF")).firstMatch.exists, "sharing a markdown row did not offer PDF")
        asOriginal.tap()
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "choosing the original file did not open the system share sheet")
        let captions = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "LP.CaptionBar"))
        XCTAssertTrue(captions.firstMatch.waitForExistence(timeout: 10), "the share sheet does not say what it shares")
        XCTAssertFalse(captions.matching(NSPredicate(format: "label CONTAINS[c] %@", "pdf")).firstMatch.exists, "choosing the original file shared a PDF")
    }

    func testTheProjectsEntryIsOnTheHimawariPageOnlyWhenThereIsAProject() throws {
        let some = DemoApp.launch("next-19-her-with-projects")
        let entry = some.collectionViews.firstMatch.buttons["项目"]
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "a Himawari page with projects has no Projects row")
        entry.tap()
        XCTAssertTrue(some.navigationBars["项目"].waitForExistence(timeout: 5), "the Projects row does not open the list")
        XCTAssertTrue(some.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "家庭账本", "做好了")).firstMatch.exists, "the finished project does not say it is done")
        some.terminate()
        let none = DemoApp.launch("next-3-her")
        XCTAssertTrue(none.collectionViews.firstMatch.waitForExistence(timeout: 10), "the Himawari page has no list")
        XCTAssertFalse(none.collectionViews.firstMatch.buttons["项目"].exists, "the Projects row shows with no projects")
    }

    func testAFinishedProjectOpensAndShowsItsProofAndAnUnfinishedOneSaysWhatIsMissing() throws {
        let done = DemoApp.launch("next-19-project-done")
        XCTAssertTrue(done.buttons["project.open"].waitForExistence(timeout: 10), "a finished web project has no Open button")
        XCTAssertTrue(done.staticTexts["2 条都验过了"].exists, "a finished project does not count what was checked")
        XCTAssertFalse(done.buttons["project.output.open"].exists, "a finished project offers live output")
        let pull = done.buttons["project.pull"]
        for _ in 0..<4 where !pull.isHittable { done.swipeUp() }
        XCTAssertTrue(pull.label.contains("检查全过 · 还没合并"), "the pull request row does not say its checks passed and it is not merged: \(pull.label)")
        pull.tap()
        XCTAssertTrue(done.navigationBars["加上每月的图"].waitForExistence(timeout: 5), "the pull request row does not open its checks")
        for name in ["test", "build"] {
            XCTAssertTrue(done.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", name, "过了")).firstMatch.exists, "the page does not say the \(name) check passed")
        }
        done.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(pull.waitForExistence(timeout: 5), "going back from the checks does not return to the project")
        for _ in 0..<4 where !done.buttons["project.open"].isHittable { done.swipeDown() }
        done.buttons.matching(NSPredicate(format: "label CONTAINS %@", "记一笔账")).firstMatch.tap()
        XCTAssertTrue(done.navigationBars["怎么验的"].waitForExistence(timeout: 5), "a checked requirement does not open its proof")
        XCTAssertTrue(done.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "12 passed")).firstMatch.exists, "the proof does not show what the check really printed")
        done.terminate()
        let lacking = DemoApp.launch("next-19-project-lacking")
        XCTAssertTrue(lacking.staticTexts["还差 1 条"].waitForExistence(timeout: 10), "an unfinished project does not say how many are missing")
        XCTAssertFalse(lacking.buttons["project.pull"].exists, "a project kept off GitHub shows a pull request")
        XCTAssertFalse(lacking.buttons["project.open"].exists, "a project with nothing to open offers Open")
        XCTAssertFalse(lacking.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "都验过了")).firstMatch.exists, "an unfinished project claims everything was checked")
        lacking.terminate()
        let working = DemoApp.launch("next-19-project-working")
        XCTAssertTrue(working.staticTexts["做到这几条才算做完"].waitForExistence(timeout: 10), "a project in progress does not list what it must meet")
        XCTAssertFalse(working.staticTexts["以前的版本"].exists, "a project with no version shows a version list")
        working.buttons["project.output.open"].tap()
        let running = working.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "$ npm test")).firstMatch
        XCTAssertTrue(running.waitForExistence(timeout: 10), "a project in progress does not show the command it is running")
        XCTAssertTrue(running.label.contains("还在跑"), "a running command is not marked as still running: \(running.label)")
    }

    func testSeveralJobsAreGroupedByWhoTheyWaitForAndOnlyAReadyOneCanBeMerged() throws {
        let app = DemoApp.launch("next-19-project-lines")
        XCTAssertTrue(app.staticTexts["等你"].waitForExistence(timeout: 10), "jobs that wait for the Owner are not in a group of their own")
        for (title, state) in [("首页先看这个月", "等你定"), ("发到网上", "等你点合并"), ("深色模式", "在做"), ("图表也跟着变深", "等“深色模式”做完再开始"), ("导出表格", "在排队合并"), ("按分类看", "合好了")] {
            let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", title, state)).firstMatch
            for _ in 0..<4 where !row.exists { app.swipeUp() }
            XCTAssertTrue(row.exists, "the job \(title) does not say \(state)")
        }
        app.terminate()

        let asking = DemoApp.launch("next-19-project-line-asking")
        XCTAssertTrue(asking.staticTexts["首页先看哪个？"].waitForExistence(timeout: 10), "two sides that disagree are not put to the Owner")
        XCTAssertTrue(asking.buttons["先看全年"].exists && asking.buttons["先看这个月"].exists, "the two choices cannot be picked")
        XCTAssertFalse(asking.buttons["project.merge"].exists, "a job that still waits for a decision can be merged")
        asking.terminate()

        let ready = DemoApp.launch("next-19-project-line-ready")
        let merge = ready.buttons["project.merge"]
        XCTAssertTrue(merge.waitForExistence(timeout: 10), "a job that passed everything has no Merge button")
        merge.tap()
        XCTAssertTrue(ready.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "在排队合并")).firstMatch.waitForExistence(timeout: 5), "merging does not say it is in the queue")
        XCTAssertFalse(merge.exists, "Merge can be tapped again after it was tapped")
    }

    func testAProjectOpensAsAConversationWithOneLineAboutHowFarItIsAndThePlanBehindIt() throws {
        let app = DemoApp.launch("next-19-project-talk")
        let strip = app.buttons["project.strip"]
        XCTAssertTrue(strip.waitForExistence(timeout: 10), "a project's conversation does not say how far it is")
        XCTAssertTrue(strip.label.contains("1 件等你") && strip.label.contains("过了 2/5 条"), "the line says \(strip.label)")
        let said = app.staticTexts.matching(NSPredicate(format: "label == %@", "在主对话说的"))
        for _ in 0..<4 where !said.firstMatch.exists { app.swipeDown() }
        XCTAssertEqual(said.count, 1, "only what was said in the main chat may be marked so")
        for _ in 0..<4 where !app.buttons["换个时区"].exists || !app.buttons["换个时区"].isHittable { app.swipeUp() }
        let moved = app.buttons.matching(identifier: "chat.moved.to.main")
        XCTAssertTrue(moved.firstMatch.waitForExistence(timeout: 10), "words that belong elsewhere do not say where they went")
        XCTAssertEqual(moved.count, 1, "only the words that left may say so")
        XCTAssertFalse(app.staticTexts["转给主对话了。"].exists, "a line about words that left is also shown as an answer")
        XCTAssertTrue(app.buttons["换个时区"].exists, "what was decided for the Owner cannot be changed from the line that says so")
        XCTAssertFalse(app.buttons["不用了"].exists, "news that asks nothing offers a way to decline")
        let swapBack = app.buttons.matching(identifier: "project.swapBack")
        XCTAssertTrue(swapBack.firstMatch.waitForExistence(timeout: 10), "words that replaced earlier ones cannot be changed back")
        XCTAssertEqual(swapBack.count, 1, "an answer that replaced nothing offers to change it back")
        swapBack.firstMatch.tap()
        XCTAssertTrue(swapBack.firstMatch.waitForNonExistence(timeout: 5), "changing back can be tapped twice")
        strip.tap()
        XCTAssertTrue(app.staticTexts["几个人一起用"].waitForExistence(timeout: 10), "the plan does not list its stages")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(strip.waitForExistence(timeout: 5), "going back from the plan does not return to the conversation")
        let mention = app.links.matching(NSPredicate(format: "label CONTAINS %@", "拖动卡片"))
        XCTAssertEqual(mention.count, 1, "a job named in an answer cannot be opened from there, or words that name no job can")
        mention.firstMatch.tap()
        XCTAssertTrue(app.buttons["project.line.strip"].waitForExistence(timeout: 10), "a job named in an answer does not open")
        app.terminate()

        let planning = DemoApp.launch("next-19-project-talk-planning")
        let calm = planning.buttons["project.strip"]
        XCTAssertTrue(calm.waitForExistence(timeout: 10), "a project without a plan yet has no line")
        XCTAssertTrue(calm.label.contains("正在定计划"), "a project without a plan says \(calm.label)")
        XCTAssertFalse(calm.label.contains("等你"), "a project that needs nothing says it waits for the Owner")
        XCTAssertFalse(planning.staticTexts["在主对话说的"].exists, "words said here are marked as said in the main chat")
    }

    func testOneJobOpensAsAConversationWithWhoeverDoesItAndKeepsTheDetailsBehindOneLine() throws {
        let app = DemoApp.launch("next-19-project-line-talk")
        let strip = app.buttons["project.line.strip"]
        XCTAssertTrue(strip.waitForExistence(timeout: 10), "one job's conversation does not say where it is")
        expectation(for: NSPredicate(format: "label CONTAINS %@", "在做：记住位置"), evaluatedWith: strip)
        waitForExpectations(timeout: 5)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR placeholderValue CONTAINS %@", "和做这件的说", "和做这件的说")).firstMatch.exists, "a job under way does not say who answers")
        XCTAssertFalse(app.staticTexts["chat.empty.note"].exists, "a conversation with words still shows the empty note")
        strip.tap()
        let exchange = app.buttons["project.exchange.row"]
        XCTAssertTrue(exchange.waitForExistence(timeout: 10), "the details do not say what the jobs agreed on")
        XCTAssertTrue(app.staticTexts["停住过，换了一个接着做"].exists, "the details do not say that another one took over")
        exchange.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "小数可以")).firstMatch.waitForExistence(timeout: 5), "the original words cannot be read")
        app.terminate()

        let done = DemoApp.launch("next-19-project-line-talk-done")
        XCTAssertTrue(done.staticTexts["chat.empty.note"].waitForExistence(timeout: 10), "an empty conversation does not say what it is for")
        XCTAssertTrue(done.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR placeholderValue CONTAINS %@", "和统筹说", "和统筹说")).firstMatch.exists, "a finished job does not say that the coordinator answers")
        done.buttons["project.line.strip"].tap()
        XCTAssertTrue(done.descendants(matching: .any)["project.line.page"].waitForExistence(timeout: 10), "the details do not open")
        XCTAssertFalse(done.buttons["project.exchange.row"].exists, "a job that talked with nobody shows an exchange")
    }

    func testThePlanPutsWhatWaitsForTheOwnerFirstAndAnEmptyPlanOffersNothingToOpenOrStop() throws {
        let app = DemoApp.launch("next-19-project-plan")
        let asking = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "邀请同事", "等你定")).firstMatch
        XCTAssertTrue(asking.waitForExistence(timeout: 10), "the job that waits for the Owner is not on the plan")
        let open = app.buttons["project.open"]
        XCTAssertTrue(open.exists && asking.frame.maxY < open.frame.minY, "what waits for the Owner is not first")
        let checklist = app.buttons["project.checklist"]
        for _ in 0..<4 where !checklist.isHittable { app.swipeUp() }
        checklist.tap()
        XCTAssertTrue(app.staticTexts["建一个任务，刷新以后还在"].waitForExistence(timeout: 10), "the full checklist does not open")
        app.navigationBars.buttons.firstMatch.tap()
        let files = app.buttons["project.files.open"]
        for _ in 0..<4 where !files.isHittable { app.swipeUp() }
        files.tap()
        XCTAssertTrue(app.staticTexts["你给的"].waitForExistence(timeout: 10), "what the Owner gave is not listed")
        XCTAssertTrue(app.staticTexts["做出来的"].exists, "what was made is not listed")
        app.buttons.matching(identifier: "project.file").matching(NSPredicate(format: "label CONTAINS %@", "怎么邀请同事")).firstMatch.tap()
        XCTAssertTrue(app.texts(containing: "把链接发给同事").firstMatch.waitForExistence(timeout: 15), "a finished file does not open")
        XCTAssertFalse(app.texts(containing: "去北海带的东西").firstMatch.exists, "another file opens in place of the one tapped")
        app.terminate()

        let empty = DemoApp.launch("next-19-project-plan-empty")
        XCTAssertTrue(empty.staticTexts["花费"].waitForExistence(timeout: 10), "the plan of a new project does not open")
        XCTAssertFalse(empty.buttons["project.open"].exists, "a project with nothing made offers to open it")
        XCTAssertFalse(empty.buttons["project.stopAll"].exists, "a project with nothing running offers to stop it")
        XCTAssertFalse(empty.buttons["project.files.open"].exists, "a project without files offers them")
        XCTAssertFalse(empty.buttons["project.checklist"].exists, "a project without a checklist offers one")
    }

    func testTappingAChangedLineAsksWhatItShouldBecomeAndSendsOnlyOnceThereAreWords() throws {
        let app = DemoApp.launch("next-19-project-changes")
        let line = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "save(entries);")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the added line is missing")
        XCTAssertTrue(app.staticTexts["不是文字，没法逐行看"].exists, "a picture in the changes does not say why it has no lines")
        line.tap()
        let words = app.descendants(matching: .any)["project.suggestion"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "tapping a line does not ask what to change")
        XCTAssertTrue(app.staticTexts["src/app.ts · 第 13 行"].exists, "the sheet does not say which line it is about")
        let send = app.buttons["发给 Himawari"]
        XCTAssertFalse(send.isEnabled, "an empty suggestion can be sent")
        words.tap()
        words.typeText("a")
        XCTAssertTrue(send.isEnabled, "a written suggestion cannot be sent")
        send.tap()
        XCTAssertTrue(words.waitForNonExistence(timeout: 5), "sending a suggestion leaves the sheet open")
    }

    func testFileChangesShowTheRoundsChangedLinesAndAFoldOpensOnTap() throws {
        let app = DemoApp.launch("next-18-her-file-changes")
        let any = app.descendants(matching: .any)
        let counts = any.matching(NSPredicate(format: "label == %@", "加了 3 行，删了 2 行")).firstMatch
        XCTAssertTrue(counts.waitForExistence(timeout: 10), "the changes page does not count this round's lines")
        XCTAssertTrue(any.matching(NSPredicate(format: "label == %@", "删掉第 5 行：<title>向日葵花园</title>")).firstMatch.exists, "the removed title line is missing")
        XCTAssertTrue(any.matching(NSPredicate(format: "label == %@", "加上第 5 行：<title>向日葵后院</title>")).firstMatch.exists, "the added title line is missing")
        XCTAssertFalse(any.matching(NSPredicate(format: "label BEGINSWITH %@", "加上第 118 行")).firstMatch.exists, "this round shows a line added in an earlier round")
        let fold = app.buttons["省略 1 行没变的"]
        XCTAssertTrue(fold.exists, "the unchanged first line is not folded")
        XCTAssertFalse(any.matching(NSPredicate(format: "label BEGINSWITH %@", "第 1 行没变")).firstMatch.exists, "the folded line shows before tapping")
        fold.tap()
        XCTAssertTrue(any.matching(NSPredicate(format: "label == %@", "第 1 行没变：<!doctype html>")).firstMatch.waitForExistence(timeout: 5), "tapping the fold did not show the hidden line")

        let earliest = app.buttons["和最早一版比"]
        XCTAssertTrue(earliest.exists, "a file with three versions offers no comparison with the first one")
        earliest.tap()
        XCTAssertTrue(any.matching(NSPredicate(format: "label == %@", "加了 5 行，删了 2 行")).firstMatch.waitForExistence(timeout: 5), "comparing with the first version does not count every change since then")
        let night = any.matching(NSPredicate(format: "label == %@", "加上第 118 行：// 夜里也能玩")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(night, in: app, swipes: 6), "comparing with the first version leaves out a change from the earlier round")
    }

    func testFileVersionsLinkEachLaterVersionToItsChangesAndTheFirstToNothing() throws {
        let app = DemoApp.launch("next-18-her-file-versions")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the versions page has no list")
        let third = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "第 3 版")).firstMatch
        XCTAssertTrue(third.waitForExistence(timeout: 5), "version 3 has no row to open")
        XCTAssertTrue(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "第 2 版")).firstMatch.exists, "version 2 has no row to open")
        XCTAssertFalse(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "第 1 版")).firstMatch.exists, "the first version opens a comparison with nothing")
        XCTAssertTrue(page.staticTexts["最早的版本"].exists, "the first version does not say it is the first")
        third.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "加了 3 行，删了 2 行")).firstMatch.waitForExistence(timeout: 5), "version 3 does not open its changes against version 2")
        XCTAssertFalse(app.buttons["和最早一版比"].exists, "a version opened from the list offers the scope switch meant for the newest copy")
    }

    func testFilesThatCannotBeComparedByLineShowNoLineRows() throws {
        let large = DemoApp.launch("next-18-her-file-changes-too-large")
        XCTAssertTrue(large.staticTexts["文件太大，没法逐行比"].waitForExistence(timeout: 10), "a too-large file does not say why there are no lines")
        XCTAssertTrue(large.buttons["打开改后"].exists, "a too-large file offers no way to open the new version")
        XCTAssertFalse(large.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@", "加上第", "删掉第")).firstMatch.exists, "a too-large file shows line rows")

        let image = DemoApp.launch("next-18-her-file-changes-image")
        let any = image.descendants(matching: .any)
        XCTAssertTrue(any.matching(NSPredicate(format: "label BEGINSWITH %@", "改前")).firstMatch.waitForExistence(timeout: 10), "an image change has no before picture")
        XCTAssertTrue(any.matching(NSPredicate(format: "label BEGINSWITH %@", "改后")).firstMatch.exists, "an image change has no after picture")
        XCTAssertFalse(any.matching(NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@", "加上第", "删掉第")).firstMatch.exists, "an image change shows line rows")
    }

    func testHimawarisMailboxShowsItsAddressCopiesItAndTurnsOffAndOnAgain() throws {
        let app = DemoApp.launch("next-20-mailbox")
        XCTAssertTrue(app.staticTexts["mailbox-address"].waitForExistence(timeout: 10), "the mailbox page has no address")
        XCTAssertEqual(app.staticTexts["mailbox-address"].label, "邮箱地址", "VoiceOver does not say what the address is")
        XCTAssertEqual(app.staticTexts["mailbox-address"].value as? String, "himawari@example.com")
        XCTAssertTrue(app.buttons["mailbox-save-contact"].exists, "the mailbox page has no way to save the address to Contacts")
        let copy = app.buttons["mailbox-copy"]
        XCTAssertEqual(copy.label, "复制地址")
        copy.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { copy.label == "复制好了" }, "copying the address says nothing")
        let power = app.buttons["mailbox-power"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(power, in: app), "the mailbox page has no off button")
        XCTAssertEqual(power.label, "停用邮箱")
        XCTAssertFalse(app.staticTexts["停用以后不收也不发。以前的信都还在。"].exists, "a mailbox that is on says it is off")
        power.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { power.label == "重新启用" }, "turning the mailbox off did not offer turning it on")
        power.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { power.label == "停用邮箱" }, "turning the mailbox on again did not take")
    }

    func testTheHimawariPageSaysTheMailboxIsOffAndHidesItWhereThereIsNone() throws {
        let off = DemoApp.launch("next-20-mailbox-off")
        let row = off.collectionViews.firstMatch.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Himawari 的邮箱")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the Himawari page has no mailbox row")
        XCTAssertTrue(row.label.contains("停用了"), "the row does not say the mailbox is off: \(row.label)")
        off.terminate()

        let none = DemoApp.launch("next-20-her-no-mailbox")
        XCTAssertTrue(none.buttons["记忆"].waitForExistence(timeout: 10), "the Himawari page did not load")
        XCTAssertFalse(none.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Himawari 的邮箱")).firstMatch.exists, "a server without a mailbox still shows the row")
    }

    func testReceivedMailSaysWhoEachIsFromAndOnlyTheOwnersIsCalledTheirs() throws {
        let app = DemoApp.launch("next-20-mailbox-received")
        let mine = app.buttons["mailbox-mail-mail-forwarded"]
        XCTAssertTrue(mine.waitForExistence(timeout: 10), "the forwarded mail has no row")
        XCTAssertTrue(mine.label.contains("你转来的"), "the forwarded mail is not called the owner's: \(mine.label)")
        let stranger = app.buttons["mailbox-mail-mail-stranger"]
        XCTAssertTrue(stranger.label.contains("不认识的人"), "the stranger's mail does not say so: \(stranger.label)")
        XCTAssertFalse(stranger.label.contains("你转来的"), "a stranger's mail is called the owner's: \(stranger.label)")
        mine.tap()
        XCTAssertTrue(app.staticTexts["转发：山田的报价"].waitForExistence(timeout: 5), "the mail did not open")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.staticTexts["报价单.pdf"].firstMatch, in: app), "the mail does not list its attachment")
        XCTAssertEqual(app.staticTexts["报价单.pdf"].firstMatch.value as? String, "182 KB", "the first thing named after the attachment is not its row")
        app.terminate()

        let empty = DemoApp.launch("next-20-mailbox-received-empty")
        XCTAssertTrue(empty.staticTexts["还没有信"].waitForExistence(timeout: 10), "an empty mailbox says nothing")
        XCTAssertFalse(empty.buttons["mailbox-mail-mail-forwarded"].exists, "an empty mailbox lists a mail")
    }

    func testAMailSaysWhatEachAddressIsWhenItIsReadOut() {
        let app = DemoApp.launch("next-20-mailbox-stranger")
        for (name, address) in [("从", "someone@example.net"), ("寄到", "himawari@example.com")] {
            let line = app.staticTexts.matching(NSPredicate(format: "label == %@ AND value == %@", name, address)).firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 10), "VoiceOver reads \(address) without saying it is \(name)")
            let itself = NSPredicate(format: "label == %@", address)
            XCTAssertEqual(app.staticTexts.matching(itself).count, line.staticTexts.matching(itself).count, "\(address) is read out a second time, outside its row")
        }
    }

    func testSentMailIsListedByWhoItWentToAndOpensWithItsLastLine() throws {
        let app = DemoApp.launch("next-20-mailbox-sent")
        let sent = app.buttons["mailbox-mail-mail-sent"]
        XCTAssertTrue(sent.waitForExistence(timeout: 10), "the sent mail has no row")
        XCTAssertTrue(sent.label.contains("salon@example.net"), "the row does not say who the mail went to: \(sent.label)")
        XCTAssertFalse(app.buttons["mailbox-mail-mail-forwarded"].exists, "received mail is listed as sent")
        sent.tap()
        let text = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "我是 AI，替Andy办事。")).firstMatch
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { DemoApp.scrollUntilOnScreen(text, in: app) }, "the sent mail does not show its last line")
    }

    func testTheNameInTheLastLineChangesAndIsHiddenWhereNothingIsSent() throws {
        let app = DemoApp.launch("next-20-mailbox-signature")
        let line = app.staticTexts["mailbox-signature-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the page has no last line")
        XCTAssertEqual(line.label, "我是 AI，替Andy办事。")
        XCTAssertFalse(app.buttons["完成"].exists, "there is something to save before anything changed")
        let name = app.textFields["mailbox-signature-name"]
        name.tap()
        name.typeText(" Li")
        app.buttons["完成"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.label != "我是 AI，替Andy办事。" }, "the last line kept the old name")
        XCTAssertTrue(line.label.contains("Li"), "the last line does not have the new name: \(line.label)")
        app.terminate()

        let receiveOnly = DemoApp.launch("next-20-mailbox-receive-only")
        XCTAssertTrue(receiveOnly.buttons["收到的信"].waitForExistence(timeout: 10), "the mailbox page did not load")
        XCTAssertFalse(receiveOnly.buttons["发出的信"].exists, "a mailbox that cannot send lists sent mail")
        XCTAssertFalse(receiveOnly.buttons["信末那一行"].exists, "a mailbox that cannot send offers a last line")
    }

    func testWebsiteAccountsSayWhichAddressIsClosedAndOneTapClosesOrReopensIt() throws {
        let app = DemoApp.launch("next-20-mailbox-accounts")
        let open = app.buttons["mailbox-account-shop.example"]
        XCTAssertTrue(open.waitForExistence(timeout: 10), "the list has no account")
        XCTAssertEqual(open.label, "网站", "VoiceOver hears a bare address instead of what the row is")
        XCTAssertEqual(open.value as? String, "shop.example", "an open address says something besides its site")
        let closed = app.buttons["mailbox-account-salon.example"]
        XCTAssertEqual(closed.value as? String, "salon.example, 地址关了", "a closed address does not say so: \(closed.label)")
        open.tap()
        let power = app.buttons["mailbox-account-power"]
        XCTAssertTrue(power.waitForExistence(timeout: 5), "the account page has no close button")
        XCTAssertEqual(power.label, "关掉这个地址")
        power.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { power.label == "重新打开" }, "closing the address did not offer opening it")
        XCTAssertTrue(app.staticTexts["关掉以后，寄到这个地址的信一律拒收。"].exists, "the page does not say what closing does")
        power.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { power.label == "关掉这个地址" }, "reopening the address did not take")
        app.terminate()

        let empty = DemoApp.launch("next-20-mailbox-accounts-empty")
        XCTAssertTrue(empty.staticTexts["还没有注册过网站"].waitForExistence(timeout: 10), "an empty list says nothing")
        XCTAssertFalse(empty.buttons["mailbox-account-shop.example"].exists, "an empty list shows an account")
    }

    func testHimawarisPhoneShowsItsNumberAndTurnsOffAndOnAgain() throws {
        let app = DemoApp.launch("next-23-phone")
        let number = app.descendants(matching: .any)["phone-number"].firstMatch
        XCTAssertTrue(number.waitForExistence(timeout: 10), "the phone page has no number")
        XCTAssertTrue(app.descendants(matching: .any)["phone-spent"].firstMatch.exists, "the phone page does not say what was spent")
        let power = app.buttons["phone-power"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(power, in: app), "the phone page has no off button")
        XCTAssertEqual(power.label, "停用电话")
        XCTAssertFalse(app.staticTexts["停用以后不打也不接，以前的通话文字还在。"].exists, "a phone that is on says it is off")
        power.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { power.label == "重新启用" }, "turning the phone off did not offer turning it on")
        power.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { power.label == "停用电话" }, "turning the phone on again did not take")
    }

    func testTheHimawariPageSaysThePhoneIsOffAndHidesItWhereThereIsNone() throws {
        let off = DemoApp.launch("next-23-phone-off")
        let row = off.collectionViews.firstMatch.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Himawari 的电话")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the Himawari page has no phone row")
        XCTAssertTrue(row.label.contains("停用了"), "the row does not say the phone is off: \(row.label)")
        off.terminate()

        let none = DemoApp.launch("next-23-her-no-phone")
        XCTAssertTrue(none.buttons["设置"].waitForExistence(timeout: 10), "the Himawari page did not load")
        XCTAssertFalse(none.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Himawari 的电话")).firstMatch.exists, "a server without a phone still shows the row")
    }

    func testEveryCallIsListedWithItsResultAndOpensToWhatBothSidesSaid() throws {
        let app = DemoApp.launch("next-23-phone-calls")
        let booked = app.buttons["phone-call-call-booked"]
        XCTAssertTrue(booked.waitForExistence(timeout: 10), "the booked call has no row")
        XCTAssertTrue(booked.label.contains("订好了"), "the row does not say it was booked: \(booked.label)")
        let refused = app.buttons["phone-call-call-refused"]
        XCTAssertFalse(refused.label.contains("订好了"), "a refused call is called booked: \(refused.label)")
        XCTAssertTrue(refused.label.contains("不接 AI 电话"), "the refused call does not say why: \(refused.label)")
        booked.tap()
        for words in ["18 点半有位", "问问有没有吧台", "没有录音"] {
            let said = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { DemoApp.scrollUntilOnScreen(said, in: app) }, "the call does not show \(words)")
        }
        app.terminate()

        let empty = DemoApp.launch("next-23-phone-calls-empty")
        XCTAssertTrue(empty.staticTexts["还没有电话"].waitForExistence(timeout: 10), "a phone without calls says nothing")
        XCTAssertFalse(empty.buttons["phone-call-call-booked"].exists, "a phone without calls lists one")
    }

    func testACallThatCameInSaysWhoLeftWhatMessageAndNoCost() throws {
        let app = DemoApp.launch("next-23-phone-calls")
        let message = app.buttons["phone-call-call-message"]
        XCTAssertTrue(message.waitForExistence(timeout: 10), "the call that came in has no row")
        for words in ["来电", "留了话"] {
            XCTAssertTrue(message.label.contains(words), "the row does not say \(words): \(message.label)")
        }
        XCTAssertFalse(app.buttons["phone-call-call-booked"].label.contains("来电"), "a call it made is listed as one that came in")
        message.tap()
        XCTAssertTrue(app.navigationBars["来电文字"].waitForExistence(timeout: 5), "the message page has another title")
        for words in ["周六停车场在施工", "没有录音"] {
            let said = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { DemoApp.scrollUntilOnScreen(said, in: app) }, "the message does not show \(words)")
        }
        XCTAssertFalse(app.staticTexts["话费"].exists, "a call that came in shows a cost")
    }

    func testTheMonthlyLimitNeverDropsWhatWasTypedAndOnlySavesAWholeNumber() throws {
        let app = DemoApp.launch("next-23-phone-limit")
        let limit = app.textFields["phone-limit"]
        XCTAssertTrue(limit.waitForExistence(timeout: 10), "the limit page has no field")
        XCTAssertEqual(limit.value as? String, "1500")
        limit.tap()
        limit.typeText("a0")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { limit.value as? String == "1500a0" }, "the field dropped something typed right after a letter: \(String(describing: limit.value))")
        let done = app.buttons["完成"].firstMatch
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !done.isEnabled }, "something that is not a number can be saved")
        XCTAssertTrue(app.staticTexts["只能填 0 到 1,000,000 的整数。"].waitForExistence(timeout: 5), "nothing says why it cannot be saved")
        limit.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 2) + "0")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { limit.value as? String == "15000" }, "the field is not what was typed: \(String(describing: limit.value))")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { done.isEnabled }, "a whole number cannot be saved")
        done.tap()
        let most = app.descendants(matching: .any)["phone-most"].firstMatch
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { most.exists && most.label.contains("15,000") }, "the phone page kept the old limit")
    }

    func testAPlaceThatRefusedAiIsAllowedAgainAndTheListEmpties() throws {
        let app = DemoApp.launch("next-23-phone-shops")
        let allow = app.buttons["phone-allow-+81300000001"]
        XCTAssertTrue(allow.waitForExistence(timeout: 10), "the shop that refused AI is not listed")
        allow.tap()
        XCTAssertTrue(app.staticTexts["还没有"].waitForExistence(timeout: 5), "allowing the only shop left the list as it was")
        XCTAssertFalse(allow.exists, "the shop is still listed")
        app.terminate()

        let empty = DemoApp.launch("next-23-phone-shops-empty")
        XCTAssertTrue(empty.staticTexts["还没有"].waitForExistence(timeout: 10), "an empty list says nothing")
        XCTAssertFalse(empty.buttons["phone-allow-+81300000001"].exists, "an empty list shows a shop")
    }

    func testDoneActionsListEachThingWithWhatItIsNowAndOneTapDoesWhatTheButtonSays() throws {
        let app = DemoApp.launch("next-16-done-actions")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the done-actions page has no list")
        let calendar = page.buttons["done-action-action-calendar"]
        XCTAssertTrue(calendar.waitForExistence(timeout: 5), "the calendar event has no row")
        XCTAssertFalse(calendar.label.contains("可以撤回"), "a row still shows an undo state word: \(calendar.label)")
        let reminder = page.buttons["done-action-action-call"]
        XCTAssertTrue(reminder.waitForExistence(timeout: 5), "the reminder has no row")
        XCTAssertTrue(reminder.label.contains("给妈妈打电话"), "the reminder row does not name the reminder: \(reminder.label)")
        XCTAssertTrue(reminder.label.contains("提醒时间"), "the reminder row does not say when it reminds: \(reminder.label)")
        let weekly = page.buttons["done-action-action-reminder"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(weekly, in: app, swipes: 6), "the deleted reminder has no row")
        XCTAssertTrue(weekly.label.contains("已撤回"), "a deleted reminder's row does not say it was undone: \(weekly.label)")
        XCTAssertFalse(weekly.label.contains("提醒时间"), "a deleted reminder's row still says when it reminds: \(weekly.label)")
        for _ in 0..<3 { app.swipeUp() }
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "发出前等几秒")).firstMatch.exists, "the wait-before-sending setting is still at the bottom of what was done")

        let undo = DemoApp.launch("next-16-done-action-undo")
        XCTAssertTrue(undo.navigationBars["提醒"].waitForExistence(timeout: 10), "the page title is not just the kind of thing")
        XCTAssertTrue(undo.staticTexts["给妈妈打电话"].exists, "the page does not show the reminder itself")
        XCTAssertEqual(undo.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "给妈妈打电话")).count, 1, "the reminder's text shows more than once")
        XCTAssertTrue(undo.buttons["done-action-open"].exists, "the reminder's time does not open the reminder")
        let why = undo.descendants(matching: .any)["done-action-why"]
        XCTAssertTrue(why.exists, "the page does not say why it was done")
        XCTAssertTrue(why.label.contains("Himawari 回顾时自己做的"), "the page does not say where it came from: \(why.label)")
        XCTAssertTrue(why.label.contains("还没有提醒"), "the page does not give Himawari's own reason: \(why.label)")
        XCTAssertEqual(undo.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "可以撤回")).count, 0, "the page still shows an undo state word")
        let button = undo.buttons["done-action-undo"]
        XCTAssertTrue(button.waitForExistence(timeout: 5), "an undoable entry has no undo button")
        XCTAssertEqual(button.label, "删除这个提醒", "the button does not say what it does")
        button.tap()
        XCTAssertTrue(undo.staticTexts["已删除，到时不会再提醒你"].waitForExistence(timeout: 5), "deleting did not show the reminder deleted in place")
        XCTAssertFalse(undo.buttons["done-action-undo"].exists, "the undo button stays after undoing")
        XCTAssertFalse(undo.buttons["done-action-open"].exists, "a deleted reminder still opens as if it were there")
    }

    func testTheVaultListsWhatWasPaidAndSaysWhichPaymentIsNotConfirmed() throws {
        let app = DemoApp.launch("next-23-vault-payments")
        let made = app.buttons["payments-made"]
        XCTAssertTrue(made.waitForExistence(timeout: 10), "the vault has no row for payments made")
        XCTAssertTrue(made.label.contains("2"), "the row does not count the payments: \(made.label)")
        attachScreenshot("vault payments", app: app)
        made.tap()
        let paid = app.buttons["payment-payment-beans"]
        XCTAssertTrue(paid.waitForExistence(timeout: 5), "the payments page does not list the payment")
        XCTAssertTrue(paid.label.contains("¥3,480"), "a payment does not say how much: \(paid.label)")
        XCTAssertFalse(paid.label.contains("还没确认"), "a confirmed payment says it is not confirmed: \(paid.label)")
        XCTAssertTrue(app.buttons["payment-payment-unknown"].label.contains("可能付了，还没确认"), "an unconfirmed payment does not say so")
        attachScreenshot("payments made", app: app)
        paid.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "M-20261201")).firstMatch.waitForExistence(timeout: 5), "a payment's page does not show its order number")
        app.terminate()

        let empty = DemoApp.launch("next-23-vault-no-payments")
        XCTAssertTrue(empty.navigationBars.firstMatch.waitForExistence(timeout: 10), "the vault did not open")
        XCTAssertFalse(empty.buttons["payments-made"].exists, "the vault offers a payments page when nothing was paid")
    }

    func testTheVaultListsFilePasswordsThatCanBeReplacedOrDeletedButNotSeen() throws {
        let app = DemoApp.launch("next-31-vault-files")
        let file = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "11月工资单.pdf")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10), "the vault does not list the file password")
        XCTAssertTrue(app.staticTexts[AppStrings.manage("vaultKindFile")].firstMatch.exists, "file passwords have no group of their own")
        XCTAssertTrue(file.label.contains("用过"), "the row does not say when it was last used: \(file.label)")
        attachScreenshot("vault files", app: app)
        file.tap()
        XCTAssertTrue(app.buttons[AppStrings.manage("vaultDelete")].firstMatch.waitForExistence(timeout: 5), "a file password cannot be deleted")
        XCTAssertFalse(app.staticTexts[AppStrings.manage("vaultSiteRow")].exists, "a file password names a website")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "second", "second")).firstMatch.exists, "the page shows the password")
        attachScreenshot("vault file password", app: app)
        app.terminate()

        let without = DemoApp.launch("next-31-vault-no-files")
        XCTAssertTrue(without.buttons.matching(NSPredicate(format: "label CONTAINS %@", "bank.example.com")).firstMatch.waitForExistence(timeout: 10), "the vault does not list the website password")
        XCTAssertFalse(without.staticTexts[AppStrings.manage("vaultKindFile")].exists, "an empty file group is shown")
    }

    func testAllowancesAreGroupedByHowLongTheyLastAndTakenBackFromTheirOwnPage() throws {
        let app = DemoApp.launch("next-3-her-allowances")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the page of things not asked again has no list")
        for heading in ["以后都行", "几天内都行", "这件事办完前都行"] {
            XCTAssertTrue(page.staticTexts[heading].firstMatch.waitForExistence(timeout: 5), "no group says \(heading)")
        }
        XCTAssertFalse(app.buttons["撤销"].exists, "a list row still carries a take-back button that is easy to hit by accident")
        let hold = app.buttons["allowances-hold"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(hold, in: app), "the wait before sending is not on this page")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "10 秒", "10 秒")).firstMatch.exists, "the wait does not show the current 10 seconds")
        app.swipeDown()

        let hotel = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "在酒店网站上填入住信息")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(hotel, in: app), "the hotel task has no row")
        XCTAssertTrue(hotel.label.contains("订酒店"), "the row does not say which task it is for: \(hotel.label)")
        hotel.tap()
        let ask = app.buttons["以后先问我"]
        XCTAssertTrue(ask.waitForExistence(timeout: 5), "an allowance cannot be taken back from its own page")
        ask.tap()
        XCTAssertTrue(ask.waitForNonExistence(timeout: 5), "taking an allowance back does not return to the list")
        XCTAssertFalse(hotel.exists, "an allowance that was taken back is still listed")
        XCTAssertFalse(page.staticTexts["这件事办完前都行"].exists, "an empty group keeps its heading")
        XCTAssertTrue(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "给 田中 发邮件")).firstMatch.exists, "taking one back removed another one")
        app.terminate()

        let empty = DemoApp.launch("next-3-her-allowances-empty")
        XCTAssertTrue(empty.staticTexts["还没有不用再问的事"].waitForExistence(timeout: 10), "the empty page does not say there is nothing")
        XCTAssertFalse(empty.staticTexts["以后都行"].exists, "the empty page shows a group")
    }

    func testDoneActionsShowOneRowPerRequestNamingEachMemoryAndRestoreOneOrAll() throws {
        let app = DemoApp.launch("next-16-done-actions")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the done-actions page has no list")
        let tidy = page.buttons["done-action-batch-run-tidy"]
        XCTAssertTrue(tidy.waitForExistence(timeout: 5), "the three forgotten memories of one request have no row")
        XCTAssertTrue(tidy.label.contains("作废了 3 条记忆"), "the request row does not say how many memories it forgot: \(tidy.label)")
        XCTAssertTrue(tidy.label.contains("整理一下我的记忆"), "the request row does not quote what the owner asked: \(tidy.label)")
        XCTAssertFalse(page.buttons["done-action-action-forget-1"].exists, "each forgotten memory still has its own row in the list")
        XCTAssertTrue(page.buttons["done-action-action-calendar"].exists, "an action that is not a memory change lost its own row")
        app.terminate()

        let batch = DemoApp.launch("next-16-done-action-batch")
        let umbrella = batch.buttons["done-action-action-forget-2"]
        XCTAssertTrue(umbrella.waitForExistence(timeout: 10), "the request page does not list the forgotten memories")
        XCTAssertTrue(umbrella.label.contains("出门前提醒带伞"), "a forgotten memory is not named: \(umbrella.label)")
        XCTAssertTrue(batch.staticTexts["能撤回的事 Himawari 直接做，不先问。"].exists, "the request page does not say why it did not ask first")
        XCTAssertEqual(batch.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "照你立的规则")).count, 0, "a built-in default is shown as a rule the owner set")
        umbrella.tap()
        let restore = batch.buttons["done-action-undo"]
        XCTAssertTrue(restore.waitForExistence(timeout: 5), "a forgotten memory has no restore button on its own page")
        XCTAssertTrue(restore.label.contains("恢复这条记忆"), "the restore button does not say what it does: \(restore.label)")
        restore.tap()
        XCTAssertTrue(batch.staticTexts["已恢复这条记忆"].waitForExistence(timeout: 5), "restoring did not mark the memory restored")
        batch.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(umbrella.waitForExistence(timeout: 5), "going back does not return to the request page")
        XCTAssertTrue(umbrella.label.contains("已恢复"), "the restored memory is not marked restored in the request: \(umbrella.label)")
        let all = batch.buttons["done-action-batch-undo"]
        XCTAssertTrue(all.waitForExistence(timeout: 5), "the request page has no restore-all button")
        XCTAssertTrue(all.label.contains("全部恢复"), "the restore-all button does not say what it does: \(all.label)")
        all.tap()
        let rest = ["done-action-action-forget-1", "done-action-action-forget-3"].map { batch.buttons[$0] }
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { rest.allSatisfy { $0.label.contains("已恢复") } }, "restore-all left a memory forgotten: \(rest.map { $0.label })")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !all.exists }, "restore-all stays after everything is restored")
    }

    func testAChangedMemoryShowsWhatItSaidBeforeAndTheRealReasonItWasDone() throws {
        let app = DemoApp.launch("next-16-done-action-memory")
        XCTAssertTrue(app.staticTexts["2027 年 1 月搬到东京"].waitForExistence(timeout: 10), "the changed memory's page does not say which memory it was")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "原来是", "12 月搬到东京")).firstMatch.exists, "the changed memory's page does not show what it said before")
        let why = app.descendants(matching: .any)["done-action-why"]
        XCTAssertTrue(why.label.contains("你在对话里说"), "the page does not say the owner asked for it: \(why.label)")
        XCTAssertTrue(why.label.contains("我下个月搬到东京"), "the page does not quote what the owner said: \(why.label)")
        XCTAssertEqual(app.buttons["done-action-undo"].label, "改回原来的样子", "the button does not say what it does")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "照你立的规则")).count, 0, "a built-in default is shown as a rule the owner set")
    }

    func testAChangedFileInDoneActionsShowsItsLineCountsOpensTheChangesAndUndoesInOneTap() throws {
        let app = DemoApp.launch("next-16-done-actions")
        let row = app.buttons["done-action-action-file"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "a changed file has no row in done actions")
        XCTAssertTrue(row.label.contains("改了 sunflower-garden.html"), "the file row does not name the file: \(row.label)")
        XCTAssertTrue(app.waitFor(10) { row.label.contains("加了 3 行，删了 2 行") }, "the file row does not count the changed lines: \(row.label)")
        XCTAssertFalse(app.buttons["done-action-action-calendar"].label.contains("行，删了"), "a row that is not a file shows line counts")
        app.terminate()

        let page = DemoApp.launch("next-18-done-action-file")
        XCTAssertTrue(page.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "晶能塔")).firstMatch.waitForExistence(timeout: 10), "the file row does not open the changed lines")
        let undo = page.buttons["done-action-file-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "the changes page has no undo button")
        XCTAssertEqual(undo.label, "撤回这个文件（回到改之前）")
        undo.tap()
        XCTAssertTrue(page.staticTexts["已撤回"].waitForExistence(timeout: 5), "undoing the file did not mark it undone")
        XCTAssertFalse(page.buttons["done-action-file-undo"].exists, "the undo button stays after undoing")
    }

    func testTheSkillsPageListsYoursAndBuiltInAndABuiltInOneCannotBeDeleted() throws {
        let app = DemoApp.launch("next-20-her-skills")
        let own = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "把收据整理成报销表时用")).firstMatch
        XCTAssertTrue(own.waitForExistence(timeout: 10), "the owner's skill is not listed with when it is used")
        let off = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "已停用"))
        XCTAssertEqual(off.count, 1, "only the skill that is off should say so")
        let add = app.buttons["添加技能"].firstMatch
        XCTAssertTrue(add.exists, "the page has no way to add a skill")
        let tell = app.buttons["和 Himawari 说一个"].firstMatch
        XCTAssertTrue(DemoApp.tap(add, until: tell), "the add button does not offer telling Himawari a skill")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
        XCTAssertTrue(tell.waitForNonExistence(timeout: 5), "tapping elsewhere does not close the add menu")
        own.tap()
        XCTAssertTrue(app.staticTexts["日期要用收据上的，不是今天"].waitForExistence(timeout: 5), "the skill does not show the words it was learned from")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "4 次")).firstMatch.exists, "the skill does not say how often it was read")
        app.terminate()

        let bundled = DemoApp.launch("next-20-her-skill-bundled")
        XCTAssertTrue(bundled.buttons["在对话里改"].waitForExistence(timeout: 10), "a built-in skill cannot be changed in chat")
        XCTAssertFalse(bundled.buttons["删除"].exists, "a built-in skill offers a delete button")
        XCTAssertFalse(bundled.buttons["换回自带的"].exists, "an unchanged built-in skill offers going back to itself")
        XCTAssertFalse(bundled.staticTexts["用起来怎么样"].exists, "a built-in skill shows a usage section")
    }

    func testASkillShowsWhatAVersionChangedAndGoesBackToTheOneBefore() throws {
        let app = DemoApp.launch("next-20-her-skill-changes")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "每段下面算小计")).firstMatch.waitForExistence(timeout: 10), "the version does not show the line it added")
        let back = app.buttons["换回第 1 版"]
        XCTAssertTrue(back.waitForExistence(timeout: 5), "the version in use does not offer the one before it")
        back.tap()
        XCTAssertTrue(app.buttons["换回第 2 版"].waitForExistence(timeout: 5), "going back to version 1 does not offer version 2 again")
        XCTAssertFalse(app.buttons["换回第 1 版"].exists, "version 1 is still offered after going back to it")
    }

    func testTheSoulPageShowsItsWordsAndSavesAnEditAsANewVersion() throws {
        let app = DemoApp.launch("next-26-her-soul")
        XCTAssertTrue(app.staticTexts["只说结论。要细节时再展开。"].waitForExistence(timeout: 10), "the Soul page does not show its words")
        XCTAssertFalse(app.buttons["soul.proposal"].exists, "the page says a change is suggested when none is")
        app.buttons["编辑"].firstMatch.tap()
        let words = app.textViews["soul.text"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "the words cannot be edited")
        let save = app.buttons["存"].firstMatch
        XCTAssertFalse(save.isEnabled, "nothing changed and it can still be saved")
        words.typeText("多问一句。")
        XCTAssertTrue(save.isEnabled, "a changed text cannot be saved")
        save.tap()
        XCTAssertTrue(words.waitForNonExistence(timeout: 5), "saving does not close the editor")
        let version = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "第 3 版")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(version, in: app), "saving did not make a new version")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.staticTexts["花钱、发信、删东西照样先问你，写在这里也不会变。"].firstMatch, in: app), "the page does not say that spending, sending and deleting still ask first")
    }

    func testASoulThatIsTooLongSaysByHowMuchAndCannotBeSaved() throws {
        let app = DemoApp.launch("next-26-her-soul-too-long")
        let edit = app.buttons["编辑"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "the Soul page offers no edit")
        edit.tap()
        let words = app.textViews["soul.text"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "the words cannot be edited")
        words.typeText("再多几个字")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "多了", "删掉一些才能存")).firstMatch.exists, "a text that is too long does not say by how much")
        XCTAssertFalse(app.buttons["存"].firstMatch.isEnabled, "a text that is too long can be saved")
    }

    func testAnOlderSoulShowsItsWordsAndGoesBackAsANewVersion() throws {
        let app = DemoApp.launch("next-26-her-soul-versions")
        let changed = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "你在聊天里说的")).firstMatch
        XCTAssertTrue(changed.waitForExistence(timeout: 10), "the versions do not say how each came about")
        changed.tap()
        XCTAssertTrue(app.staticTexts["以后跟我说话只说结论，我要细节再问你"].waitForExistence(timeout: 5), "the version does not show the words it came from")
        XCTAssertFalse(app.buttons["换回这一版"].exists, "the version in use offers going back to itself")
        app.terminate()

        let first = DemoApp.launch("next-26-her-soul-version")
        let back = first.buttons["换回这一版"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10), "an older version cannot be returned to")
        back.tap()
        XCTAssertTrue(first.buttons.matching(NSPredicate(format: "label CONTAINS %@", "换回第 1 版")).firstMatch.waitForExistence(timeout: 5), "going back did not make a new version")
    }

    func testASuggestedChangeToTheSoulOpensTheCardWithItsReasons() throws {
        let app = DemoApp.launch("next-26-her-soul-proposal")
        let suggested = app.buttons["soul.proposal"].firstMatch
        XCTAssertTrue(suggested.waitForExistence(timeout: 10), "the Soul page does not say a change is waiting")
        suggested.tap()
        XCTAssertTrue(app.buttons["照这样改"].firstMatch.waitForExistence(timeout: 5), "the card cannot be agreed to")
        XCTAssertTrue(app.buttons["不改"].firstMatch.exists, "the card cannot be turned down")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "又是一堆，你直接定")).firstMatch.exists, "the card cuts off the words it is based on")
    }

    func testASkillCanBeNamedInTheChatAndTakenOutInTwoFormatsAndOneThatIsOffCannotBeNamed() throws {
        let app = DemoApp.launch("next-20-her-skill")
        let use = app.buttons["用它"].firstMatch
        XCTAssertTrue(use.waitForExistence(timeout: 10), "a skill that is on cannot be named in the chat from its page")
        let export = app.buttons["导出"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(export, in: app), "the skill cannot be taken out")
        export.tap()
        XCTAssertTrue(app.buttons["技能（zip）"].waitForExistence(timeout: 5), "exporting does not offer the skill by itself")
        XCTAssertTrue(app.buttons["插件包（zip）"].exists, "exporting does not offer a plugin package")
        app.terminate()

        let list = DemoApp.launch("next-20-her-skills")
        let off = list.buttons.matching(NSPredicate(format: "label CONTAINS %@", "写技能")).firstMatch
        XCTAssertTrue(off.waitForExistence(timeout: 10), "the skill that is off is not listed")
        off.tap()
        XCTAssertTrue(list.switches["启用"].firstMatch.waitForExistence(timeout: 5), "the skill page did not open")
        XCTAssertFalse(list.buttons["用它"].exists, "a skill that is off can still be named")
    }

    func testATrialShowsBothSidesAndASkillWithoutOneShowsNoTrial() throws {
        let app = DemoApp.launch("next-20-her-skill")
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "6 条里，带着它做到 6 条，不带 3 条")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "the skill does not say how the trial went")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["分类各有小计，带着，2 次做到 2 次，不带，2 次做到 0 次"].firstMatch.waitForExistence(timeout: 5), "the trial does not compare the two sides check by check")
        app.buttons["看两边做出来的"].tap()
        XCTAssertTrue(app.staticTexts["交通和吃饭下面都有小计"].waitForExistence(timeout: 5), "the side with the skill does not show why a check was met")
        XCTAssertFalse(app.staticTexts["只有一个总数，没有分类"].exists, "the two sides are mixed together")
        app.buttons["不带"].tap()
        XCTAssertTrue(app.staticTexts["只有一个总数，没有分类"].waitForExistence(timeout: 5), "the side without the skill does not show why a check was missed")
        app.terminate()

        let bundled = DemoApp.launch("next-20-her-skill-bundled")
        XCTAssertTrue(bundled.buttons["在对话里改"].waitForExistence(timeout: 10), "the built-in skill page did not open")
        XCTAssertFalse(bundled.staticTexts["试跑"].exists, "a skill that was never tried shows a trial")
    }

    func testAPluginIsOpenedFirstAndOnlyInstallsWhenAsked() throws {
        func row(_ title: String, in app: XCUIApplication) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        }
        let app = DemoApp.launch("next-23-her-skill-import")
        XCTAssertTrue(app.staticTexts["里面有 2 个技能"].waitForExistence(timeout: 10), "opening a plugin does not say how many skills are inside")
        XCTAssertTrue(app.staticTexts["装好以后你自己登录"].exists, "the app to connect does not say signing in comes later")
        XCTAssertTrue(app.staticTexts["1 条自动运行的命令"].exists, "what is left out is not listed")
        row("写会议纪要", in: app).tap()
        XCTAssertTrue(app.staticTexts["先写结论，再写谁要做什么、哪天之前。没定下来的单独列。"].waitForExistence(timeout: 5), "the full text of a skill cannot be read before installing")
        app.navigationBars.buttons.firstMatch.tap()
        let cancel = app.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5), "the plugin page has no cancel button")
        cancel.tap()
        XCTAssertTrue(app.navigationBars["技能"].waitForExistence(timeout: 5), "cancelling did not go back to the list")
        XCTAssertFalse(row("写会议纪要", in: app).exists, "cancelling still installed a skill")
        app.terminate()

        let installing = DemoApp.launch("next-23-her-skill-import")
        XCTAssertTrue(installing.buttons["装上"].waitForExistence(timeout: 10), "the plugin page has no install button")
        installing.buttons["装上"].tap()
        XCTAssertTrue(row("追待办", in: installing).waitForExistence(timeout: 5), "installing did not add the second skill")
        row("写会议纪要", in: installing).tap()
        let trying = installing.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "正在试")).firstMatch
        XCTAssertTrue(trying.waitForExistence(timeout: 5), "an installed skill does not say it is being tried")
    }

    func testAPluginCanBeTurnedOffAsAWhole() throws {
        let app = DemoApp.launch("next-23-her-skill-package")
        let toggle = app.switches["启用"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10), "the plugin page has no switch")
        let off = app.descendants(matching: .staticText).matching(NSPredicate(format: "label CONTAINS %@", "已停用"))
        XCTAssertEqual(off.count, 0, "a plugin that is on shows a skill as off")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertTrue(off.firstMatch.waitForExistence(timeout: 5), "turning the plugin off left its skills on")
        XCTAssertEqual(off.count, 2, "turning the plugin off did not turn off both skills")
        app.terminate()

        let bundled = DemoApp.launch("next-20-her-skill-bundled")
        XCTAssertTrue(bundled.buttons["在对话里改"].waitForExistence(timeout: 10), "the built-in skill page did not open")
        XCTAssertFalse(bundled.staticTexts["来自插件包"].exists, "a built-in skill says it came from a plugin")
    }

    func testDeletingASkillAsksFirstAndTakesItOffTheList() throws {
        let app = DemoApp.launch("next-20-her-skill")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the skill page has no list")
        let delete = app.buttons["删除"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(delete, in: app), "the skill has no delete button")
        delete.tap()
        XCTAssertTrue(app.staticTexts["删除后，这个技能和所有版本都没有了，不能恢复。只是不想用可以停用。"].waitForExistence(timeout: 5), "deleting does not say it cannot be undone")
        let confirm = try XCTUnwrap(app.buttons.matching(NSPredicate(format: "label == %@", "删除")).allElementsBoundByIndex.first(where: \.isHittable), "the question has no delete button")
        confirm.tap()
        XCTAssertTrue(app.navigationBars["技能"].waitForExistence(timeout: 5), "deleting did not go back to the list")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "把收据整理成报销表时用")).firstMatch.exists, "the deleted skill is still listed")
    }

    func testDoneActionsOfferNoUndoWhereNoneExistsAndTryingHandsItToHimawari() throws {
        let sent = DemoApp.launch("next-16-done-action-sent")
        XCTAssertTrue(sent.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "这件事做了就收不回来")).firstMatch.waitForExistence(timeout: 10), "a sent mail does not say it can't be taken back")
        XCTAssertFalse(sent.buttons["done-action-undo"].exists, "a sent mail offers an undo button")
        XCTAssertFalse(sent.buttons["done-action-try"].exists, "a sent mail offers a try-to-undo button")

        let changed = DemoApp.launch("next-16-done-action-changed")
        XCTAssertTrue(changed.staticTexts["后来又改过，撤不回这一次"].waitForExistence(timeout: 10), "a rule changed later does not say why it was not undone")
        XCTAssertFalse(changed.buttons["done-action-undo"].exists, "a rule changed later offers an undo button")
        attachScreenshot("a memory that was changed later", app: changed)
        changed.buttons["done-action-later"].firstMatch.tap()
        XCTAssertTrue(changed.staticTexts["扣款超过 5,000 日元的邮件才提醒"].waitForExistence(timeout: 5), "the button does not open the later change")
        XCTAssertTrue(changed.buttons["done-action-undo"].exists, "the later change cannot be undone from where the button leads")
        XCTAssertFalse(changed.buttons["done-action-later"].exists, "the newest change points at a later one")
        attachScreenshot("the later change", app: changed)

        let empty = DemoApp.launch("next-16-done-actions-empty")
        XCTAssertTrue(empty.staticTexts["还没有做过的事"].waitForExistence(timeout: 10), "an empty list does not say so")
        XCTAssertFalse(empty.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "done-action-")).firstMatch.exists, "an empty list shows a row")

        let attempt = DemoApp.launch("next-16-done-action-try")
        let tryButton = attempt.buttons["done-action-try"]
        XCTAssertTrue(tryButton.waitForExistence(timeout: 10), "an assisted entry has no try-to-undo button")
        tryButton.tap()
        XCTAssertTrue(attempt.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "交给 Himawari 了")).firstMatch.waitForExistence(timeout: 5), "trying to undo did not say Himawari will show a card first")
        XCTAssertFalse(attempt.buttons["done-action-try"].exists, "the try button stays after handing it over")
    }

    private func owedText(_ app: XCUIApplication, containing words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    func testOwedThingsAreGroupedByWhatIsMissingAndReadyOnesAreNoLongerAmongThem() throws {
        let app = DemoApp.launch("next-21-her-owed")
        let dinner = app.buttons["owed-owed-dinner"]
        let newsletter = app.buttons["owed-owed-newsletter"]
        XCTAssertTrue(dinner.waitForExistence(timeout: 10), "an owed thing has no row")
        XCTAssertTrue(newsletter.exists, "the second owed thing has no row")
        XCTAssertLessThan(dinner.frame.minY, newsletter.frame.minY, "the thing asked for more often is not first")
        XCTAssertTrue(owedText(app, containing: "差：打电话").exists, "the group does not say what is missing")
        XCTAssertTrue(owedText(app, containing: "要过 2 次").exists, "the group does not count how often it was asked for")
        XCTAssertFalse(owedText(app, containing: "能办了，等你说").exists, "a thing that still lacks its ability is shown as ready")
        XCTAssertFalse(app.buttons["owed-owed-concert"].exists, "an out-of-date thing is still among the owed ones")
        app.terminate()

        let ready = DemoApp.launch("next-21-her-owed-ready")
        XCTAssertTrue(ready.buttons["owed-owed-newsletter"].waitForExistence(timeout: 10), "what still lacks its ability is gone")
        XCTAssertFalse(owedText(ready, containing: "差：打电话").exists, "a thing that became possible still says what it lacked")
        XCTAssertFalse(ready.buttons["owed-owed-dinner"].exists, "a thing that became possible is asked in two places")
        ready.terminate()

        let past = DemoApp.launch("next-21-her-owed-past")
        let concert = past.buttons["owed-owed-concert"]
        XCTAssertTrue(concert.waitForExistence(timeout: 5), "an out-of-date thing is not kept in the past list")
        XCTAssertTrue(concert.label.contains("演唱会已经过了"), "an out-of-date thing does not say why it was put away: \(concert.label)")
    }

    func testWhatWaitsForAToolIsOnTheOwedPageUntilItIsDropped() throws {
        let app = DemoApp.launch("next-30-her-owed-waiting")
        let wait = owedText(app, containing: "今天的新闻，还没查到")
        XCTAssertTrue(wait.waitForExistence(timeout: 10), "what waits for a tool is not on the page")
        XCTAssertTrue(owedText(app, containing: "等联网搜索恢复").exists, "the page does not say which tool it waits for")
        attachScreenshot("the owed page with a wait", app: app)
        app.buttons["wait-drop-wait-news"].tap()
        XCTAssertTrue(wait.waitForNonExistence(timeout: 5), "a dropped wait stays on the page")
        XCTAssertTrue(app.buttons["owed-owed-dinner"].exists, "dropping the wait also took an owed thing away")
        app.terminate()
        let none = DemoApp.launch("next-21-her-owed")
        XCTAssertTrue(none.buttons["owed-owed-dinner"].waitForExistence(timeout: 10))
        XCTAssertFalse(owedText(none, containing: "恢复").exists, "the waiting group shows although nothing waits")
    }

    func testDroppingAnOwedThingKeepsItWhereItCanBePutBack() throws {
        let app = DemoApp.launch("next-21-her-owed-thing")
        XCTAssertTrue(app.staticTexts["那家店只接电话，帮我订位"].waitForExistence(timeout: 10), "the page does not name the thing")
        XCTAssertTrue(owedText(app, containing: "“那家店订上了吗”").exists, "the page does not quote every time it was asked for")
        let drop = app.buttons["owed-drop"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(drop, in: app), "an owed thing can't be dropped")
        XCTAssertFalse(app.buttons["owed-put-back"].exists, "a thing still owed offers to be put back")
        drop.tap()
        let back = app.buttons["owed-put-back"]
        XCTAssertTrue(back.waitForExistence(timeout: 5), "a dropped thing can't be put back")
        XCTAssertFalse(app.buttons["owed-drop"].exists, "a dropped thing can be dropped again")
        back.tap()
        XCTAssertTrue(app.buttons["owed-drop"].waitForExistence(timeout: 5), "putting it back did not make it owed again")
    }

    func testAReadyThingOffersItsChoiceAndAMissingOneDoesNot() throws {
        let missing = DemoApp.launch("next-21-her-owed-thing")
        XCTAssertTrue(missing.staticTexts["那家店只接电话，帮我订位"].waitForExistence(timeout: 10))
        XCTAssertFalse(missing.buttons["owed-accept"].exists, "a thing that still lacks its ability offers to be done")
        missing.terminate()

        let app = DemoApp.launch("next-21-her-owed-thing-ready")
        XCTAssertTrue(app.staticTexts["那家店只接电话，帮我订位"].waitForExistence(timeout: 10))
        let accept = app.buttons["owed-accept"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(accept, in: app), "a thing that became possible has no choice to do it")
        XCTAssertEqual(accept.label, "打电话订位")
        accept.tap()
        XCTAssertTrue(owedText(app, containing: "在办").waitForExistence(timeout: 5), "choosing it did not mark it in progress")
        XCTAssertFalse(app.buttons["owed-accept"].exists, "the choice stays after it was made")
    }

    func testWhatBecamePossibleIsAskedOnTheTasksPageAndWhatIsStillMissingIsNot() throws {
        let app = DemoApp.launch("next-21-her-with-owed")
        XCTAssertTrue(app.staticTexts["等你点头"].firstMatch.waitForExistence(timeout: 10), "nothing waits for the owner although something became possible")
        let go = app.buttons["打电话订位"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(go, in: app), "what became possible cannot be started from the tasks page")
        XCTAssertFalse(owedText(app, containing: "用你自己的邮箱订阅那份周报").exists, "something that still lacks its ability asks for an answer")
        attachScreenshot("what became possible", app: app)
        go.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !go.exists }, "the question stays after it was answered")
        let all = app.buttons["tasks.ahead"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(all, in: app), "the tasks page has no door to everything that is still to come")
        all.tap()
        XCTAssertTrue(app.navigationBars["接下来"].waitForExistence(timeout: 5), "the door does not open what is still to come")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.buttons["owed-owed-newsletter"].firstMatch, in: app), "what still lacks its ability cannot be found")
    }

    private func modelRow(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.collectionViews.firstMatch.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    func testOneTapOnAModelPutsItToUseAndTheStrengthFollowsWhatThatModelHas() throws {
        let app = DemoApp.launch("next-10-her-model")
        let saved = modelRow(app, "DeepSeek V4.1 Flash")
        let other = modelRow(app, "GLM 5.3 Flash")
        XCTAssertTrue(saved.waitForExistence(timeout: 10), "the model page has no row for the saved model")
        XCTAssertTrue(saved.isSelected, "the saved model is not marked as chosen")
        XCTAssertFalse(other.isSelected, "a model that was not chosen is marked as chosen")
        XCTAssertTrue(app.staticTexts["opencode-go"].exists, "models are not grouped under their provider")
        XCTAssertFalse(app.navigationBars.buttons["完成"].exists, "choosing a model still needs a second tap on 完成")
        attachScreenshot("model-page", app: app)

        let strength = app.buttons["model.thinking"]
        XCTAssertTrue(strength.waitForExistence(timeout: 5), "推理强度 is not on the model page")
        strength.tap()
        for level in ["自动", "低", "高", "最高"] {
            XCTAssertTrue(app.buttons[level].waitForExistence(timeout: 5), "the strength menu lacks \(level)")
        }
        XCTAssertFalse(app.buttons["标准"].exists, "the strength menu offers a level this model does not have")
        XCTAssertFalse(app.buttons["关闭"].exists, "the strength menu offers to turn off thinking this model cannot turn off")
        attachScreenshot("model-strength-menu", app: app)
        app.buttons["最高"].tap()

        other.tap()
        XCTAssertTrue(app.waitFor(5) { other.isSelected && !saved.isSelected }, "tapping a model did not move the mark to it")
        XCTAssertTrue(app.waitFor(5) { strength.label.contains("高") && !strength.label.contains("最高") }, "a model without 最高 did not fall back to its closest level: \(strength.label)")

        let fixed = modelRow(app, "MiniMax M3")
        for _ in 0..<3 where !fixed.isHittable { app.collectionViews.firstMatch.swipeUp() }
        fixed.tap()
        let cannot = app.descendants(matching: .any)["model.thinking.fixed"].firstMatch
        for _ in 0..<3 where !cannot.exists { app.collectionViews.firstMatch.swipeDown() }
        XCTAssertTrue(cannot.waitForExistence(timeout: 5), "a model whose strength cannot be set does not say so")
        XCTAssertFalse(strength.exists, "a model whose strength cannot be set still offers the menu")
        attachScreenshot("model-strength-fixed", app: app)
    }

    func testSearchFindsModelsByNameOrProviderAndSaysWhenNothingMatches() throws {
        let app = DemoApp.launch("next-10-her-model")
        XCTAssertTrue(modelRow(app, "DeepSeek V4.1 Flash").waitForExistence(timeout: 10), "the model page has no list")
        let field = app.searchFields["搜索模型或供应商"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the model page has no search field")
        field.tap()
        field.typeText("glm53")
        let match = modelRow(app, "GLM 5.3 Flash")
        XCTAssertTrue(app.waitFor(5) { match.exists && !self.modelRow(app, "DeepSeek V4.1 Flash").exists }, "searching glm53 does not leave only GLM 5.3 Flash")
        XCTAssertFalse(app.staticTexts["没有找到“glm53”"].exists, "a search with a match says nothing was found")
        attachScreenshot("model-search-found", app: app)
        field.typeText("x")
        XCTAssertTrue(app.staticTexts["没有找到“glm53x”"].waitForExistence(timeout: 5), "a search without a match does not say so")
        XCTAssertFalse(match.exists, "a search without a match still lists a model")
        attachScreenshot("model-search-nothing", app: app)
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(match.waitForExistence(timeout: 5))
        match.tap()
        XCTAssertTrue(app.waitFor(5) { match.isSelected && self.modelRow(app, "DeepSeek V4.1 Flash").exists }, "choosing a search result did not put it to use and return to the whole list")
    }

    func testRefusedModelsAreOneRowThatOpensTheirReasonAndTheProvidersWords() throws {
        let plain = DemoApp.launch("next-10-her-model")
        XCTAssertTrue(modelRow(plain, "DeepSeek V4.1 Flash").waitForExistence(timeout: 10), "the model page has no list")
        plain.collectionViews.firstMatch.swipeUp()
        XCTAssertFalse(plain.buttons["model.refused"].exists, "a page where every model works shows the unavailable row")
        plain.terminate()

        let app = DemoApp.launch("next-10-her-model-refused")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the model page has no list")
        let entry = app.buttons["model.refused"]
        for _ in 0..<4 where !entry.isHittable { page.swipeUp() }
        XCTAssertTrue(entry.waitForExistence(timeout: 5), "refused models have no unavailable row")
        XCTAssertTrue(entry.label.contains("2"), "the unavailable row does not say how many: \(entry.label)")
        XCTAssertFalse(modelRow(app, "Kimi K3").exists, "a refused model is offered as a choice")
        attachScreenshot("model-page-with-refused", app: app)
        entry.tap()
        XCTAssertTrue(app.navigationBars["暂时用不了"].waitForExistence(timeout: 5), "the unavailable row opens no page")
        XCTAssertTrue(app.staticTexts["opencode-go"].exists, "the unavailable page does not name the provider")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "供应商拒绝使用")).firstMatch.exists, "the unavailable page does not say why")
        XCTAssertTrue(app.links["去供应商那里处理"].exists || app.buttons["去供应商那里处理"].exists, "the provider's own link is not offered")
        attachScreenshot("model-refused-list", app: app)
        app.buttons["model.refused.opencode-go/kimi-k3"].tap()
        XCTAssertTrue(app.buttons["model.refused.recheck"].waitForExistence(timeout: 5), "tapping a refused model does not open its detail with a recheck button")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "subscription has ended")).firstMatch.exists, "the detail does not show the provider's own words")
    }

    func testAutomaticNamesTheModelInUseAndOnlyExaminedJobsShowAScore() throws {
        func text(_ app: XCUIApplication, _ start: String) -> XCUIElement {
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", start)).firstMatch
        }
        let untested = DemoApp.launch("next-22-her-model-automatic")
        XCTAssertTrue(text(untested, "现在用 GLM 5.3 Flash").waitForExistence(timeout: 10), "自动没写出现在用的是谁")
        let page = untested.collectionViews.firstMatch
        let jobs = untested.buttons["model.jobs"]
        for _ in 0..<4 where !jobs.isHittable { page.swipeUp() }
        jobs.tap()
        XCTAssertTrue(untested.navigationBars["哪种活用哪个模型"].waitForExistence(timeout: 5), "点不开“哪种活用哪个模型”")
        XCTAssertTrue(text(untested, "还没考，跟聊天用同一个").waitForExistence(timeout: 5), "没考过的活没写还没考")
        XCTAssertFalse(text(untested, "道题答对").exists, "没考过的活显示了成绩")
        attachScreenshot("model-jobs", app: untested)
        untested.terminate()

        let examined = DemoApp.launch("next-22-her-model-jobs")
        let title = examined.buttons["model.job.thread-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "考过的活点不开")
        XCTAssertTrue(title.label.contains("8 道题答对 8 道"), "考过的活没写成绩：\(title.label)")
        XCTAssertFalse(examined.buttons["model.job.acceptance"].exists, "没考过的活能点开")
        title.tap()
        let chosen = examined.descendants(matching: .any)["model.standing.0"].firstMatch
        XCTAssertTrue(chosen.waitForExistence(timeout: 5), "成绩页没有列出考过的模型")
        XCTAssertTrue(chosen.isSelected, "成绩页没标出选中的模型")
        XCTAssertFalse(examined.descendants(matching: .any)["model.standing.1"].firstMatch.isSelected, "没选中的模型也打了勾")
        XCTAssertTrue(text(examined, "换聊天用的模型重做一次").exists, "没写不合格时怎么办")
    }

    func testStandbyIsOffUntilItIsTurnedOnAndEachPlaceSaysHowWellItWorks() throws {
        let app = DemoApp.launch("next-3-her-voice")
        let standby = app.switches["voice.standby"]
        XCTAssertTrue(standby.waitForExistence(timeout: 10), "声音页没有待命开关")
        XCTAssertEqual(standby.value as? String, "0", "没人打开，待命自己开着")
        standby.switches.firstMatch.exists ? standby.switches.firstMatch.tap() : standby.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { standby.value as? String == "1" }, "点了待命没有打开")
        let pocket = app.descendants(matching: .any)["voice.standby.pocket"].firstMatch
        XCTAssertTrue(pocket.label.contains("还不灵"), "没过线的“放兜里”没写还不灵：\(pocket.label)")
        let ears = app.descendants(matching: .any)["voice.standby.ears"].firstMatch
        XCTAssertTrue(ears.label.contains("真机还没量"), "没量过的“戴耳机”写了别的：\(ears.label)")
    }

    func testTheStandbyCardOffersToStartAgainOnlyOnceItHasStopped() throws {
        let app = DemoApp.launch("23-listen-7-standby")
        XCTAssertTrue(app.staticTexts["待命"].waitForExistence(timeout: 10), "锁屏上没有待命卡")
        XCTAssertTrue(app.staticTexts["待命停了"].exists, "停掉的待命没有写停了")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == %@", "重新待命")).count, 1, "还在待命的卡上也有重新待命")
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

    func testTheCalendarPageOffersThreeAnswersPerAbilityAndKeepsTheOneChosen() {
        let app = DemoApp.launch("next-15-her-calendar")
        checkAbility("calendar.create", from: "直接做", to: "先问我", in: app)
        checkAbility("calendar.create", from: "先问我", to: "不许", in: app)
        let note = app.staticTexts["读过网页或邮件后，改动照样先问你。"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(note, in: app), "the calendar page does not say that outside content still asks first")
        XCTAssertFalse(app.descendants(matching: .any)["ability-device_reminder.create"].exists, "the calendar page lists an ability of another app")
    }

    func testDeletingCalendarEventsCanNeverBeDoneWithoutAsking() {
        let app = DemoApp.launch("next-15-her-calendar")
        let row = ability("calendar.delete", in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the calendar page has no choice for deleting events")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "the choice for deleting events can't be scrolled into view")
        XCTAssertTrue(DemoApp.tap(row, until: app.buttons["不许"].firstMatch), "tapping the choice for deleting events did not open its menu")
        XCTAssertTrue(app.buttons["先问我"].firstMatch.exists, "deleting events can't be set to ask first")
        XCTAssertFalse(app.buttons["直接做"].exists, "deleting events offers to go ahead without asking")
    }

    func testTheCalendarPageOffersTheAnswersBeforeSyncingIsTurnedOn() {
        let app = DemoApp.launch("next-15-her-calendar-intro")
        XCTAssertTrue(app.buttons["打开日历"].firstMatch.waitForExistence(timeout: 10), "the page is not the one shown before calendar syncing is turned on")
        XCTAssertTrue(ability("calendar.create", in: app).waitForExistence(timeout: 10), "the calendar page lists no abilities before syncing is turned on")
        XCTAssertTrue(app.buttons["打开日历"].firstMatch.exists && app.buttons["打开日历"].firstMatch.isHittable, "the list of abilities pushed the button that turns syncing on off the screen")
        checkAbility("calendar.create", from: "直接做", to: "先问我", in: app)
    }

    func testTheCalendarPageSaysWhenItsAnswersWereNotReadAndOffersToTryAgain() {
        let app = DemoApp.launch("next-15-her-calendar-unread")
        let note = app.staticTexts["没读到这里能做的事。"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10), "the calendar page says nothing when what it can do was not read")
        XCTAssertTrue(app.buttons["再试一次"].firstMatch.exists, "the calendar page offers no way to read again")
        let read = DemoApp.launch("next-15-her-calendar")
        XCTAssertTrue(ability("calendar.create", in: read).waitForExistence(timeout: 10), "the calendar page lists no abilities")
        XCTAssertFalse(read.staticTexts["没读到这里能做的事。"].exists, "the calendar page says nothing was read although it was")
    }

    func testThePhotosPageSaysHowFarItReadAndForgetsItWhenTurnedOff() {
        let app = DemoApp.launch("next-15-her-photos")
        let words = app.descendants(matching: .any)["photos.words"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 10), "the photos page does not say how far the words are read")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { shown(words).contains("认到") }, "the row does not say up to when: \(shown(words))")
        attachScreenshot("photos-page", app: app)
        let title = SourceText.zh("HimawariSenses", "item.photos.headline")
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(DemoApp.flip(toggle, to: "0"), "the photos switch did not turn off")
        XCTAssertTrue(words.waitForNonExistence(timeout: 5), "the read words are still listed after turning photos off")
        XCTAssertTrue(app.staticTexts[SourceText.zh("HimawariSenses", "photos.off")].firstMatch.waitForExistence(timeout: 5), "the page does not say the read words were deleted")
        attachScreenshot("photos-page-off", app: app)
    }

    func testAPhotoSearchStepSaysWhatItLookedForAndNothingItDidNot() {
        let app = DemoApp.launch("next-8-step-photos")
        let text = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        XCTAssertTrue(text("机票、確認番号").waitForExistence(timeout: 10), "the step does not say which words it looked for")
        XCTAssertTrue(text("羽田").exists, "the step does not say where")
        XCTAssertTrue(app.buttons["tasks.step.picture"].firstMatch.waitForExistence(timeout: 5), "the step has no picture")
        attachScreenshot("photo-search-step", app: app)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.staticTexts[SourceText.zh("HimawariChat", "tasks.photos.picked")].firstMatch, in: app), "the step does not say what the frame means")
        XCTAssertFalse(text("以前").exists, "the step names a condition that was not asked for")
    }

    func testAPhotoSearchStepOnAnotherDeviceSaysTheSmallPicturesWereNotKept() {
        let app = DemoApp.launch("next-8-step-photos-elsewhere")
        let gone = app.staticTexts[SourceText.zh("HimawariChat", "tasks.photos.sheetElsewhere")].firstMatch
        XCTAssertTrue(gone.waitForExistence(timeout: 10), "the step does not say where the small pictures are")
        XCTAssertFalse(app.buttons["tasks.step.picture"].exists, "a picture is shown on a device that cannot have it")
        XCTAssertFalse(app.staticTexts[SourceText.zh("HimawariChat", "tasks.photos.picked")].exists, "the step talks about a frame nobody can see")
        attachScreenshot("photo-search-step-elsewhere", app: app)
    }

    func testTheFilesPageListsTheChosenFoldersAndHidesThemWhenTurnedOff() {
        let app = DemoApp.launch("next-15-her-phone-folders")
        let folder = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "iCloud 云盘")).firstMatch
        let add = app.buttons["phone-folders.add"].firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 10), "the files page does not list the folder that was chosen")
        XCTAssertTrue(folder.label.contains("只能看") || (folder.value as? String ?? "").contains("只能看"), "the row does not say what Himawari may do there: \(folder.label)")
        XCTAssertTrue(add.isHittable, "no folder can be added")
        XCTAssertTrue(ability("files.find", in: app).exists, "looking for files can't be set to ask first")
        attachScreenshot("phone-folders", app: app)
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "让 Himawari 找你的文件")).firstMatch
        XCTAssertTrue(DemoApp.flip(toggle, to: "0"), "the files switch did not turn off")
        XCTAssertTrue(folder.waitForNonExistence(timeout: 5), "the folder is still listed after turning files off")
        XCTAssertFalse(add.exists, "a folder can still be added while files are off")
        XCTAssertFalse(ability("files.find", in: app).exists, "the choices still show while files are off")
        attachScreenshot("phone-folders-off", app: app)
    }

    func testTheMacMessagesPageSaysItsStateAndDeletingTheServerCopyRemovesIt() {
        let app = DemoApp.launch("next-15-her-mac-messages")
        let kept = app.descendants(matching: .any).matching(identifier: "mac-messages.kept").firstMatch
        let delete = app.buttons["删掉备份"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 10), "the server's copy can't be deleted")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "这台 Mac")).firstMatch.exists, "the page does not say where messages are switched on and off")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "最近 30 天的备份")).firstMatch.exists, "the page does not say how long the copy goes back")
        XCTAssertEqual(app.switches.count, 0, "the page offers a switch that only works on the Mac")
        attachScreenshot("mac-messages", app: app)
        delete.tap()
        XCTAssertTrue(delete.waitForNonExistence(timeout: 5), "the copy can still be deleted after it is gone")
        XCTAssertTrue(kept.exists, "the row about the copy went away instead of saying there is none")
        attachScreenshot("mac-messages-deleted", app: app)
    }

    func testTheMacFoldersPageListsEachFolderWithWhatMayBeDoneThere() {
        let app = DemoApp.launch("next-15-her-mac-folders")
        let row = { (name: String, access: String) in
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", name, access)).firstMatch
        }
        XCTAssertTrue(row("工作", "只能看").waitForExistence(timeout: 10), "the folder that is only read is not listed as such")
        XCTAssertTrue(row("下载", "能看能改").exists, "the folder that may be changed is not listed as such")
        XCTAssertFalse(app.staticTexts["还没有"].exists, "the page says there is no folder while listing two")
        XCTAssertFalse(app.buttons["添加文件夹"].exists, "the phone offers to add a folder on the Mac")
        attachScreenshot("mac-folders", app: app)
    }

    func testAFolderSaysWhatChangingMeansOnlyOnceItMayBeChanged() {
        let app = DemoApp.launch("next-15-her-phone-folder")
        let note = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "删文件每次都问")).firstMatch
        let changes = app.buttons["能看能改"].firstMatch
        XCTAssertTrue(changes.waitForExistence(timeout: 10), "the folder can't be opened up for changes")
        XCTAssertFalse(note.exists, "a folder that is only read talks about changing files")
        XCTAssertTrue(DemoApp.tap(changes, until: note), "the page does not say what happens to a file that is changed")
        attachScreenshot("phone-folder", app: app)
        XCTAssertTrue(DemoApp.tap(app.buttons["不再让 Himawari 看"].firstMatch, until: app.buttons["phone-folders.add"].firstMatch), "dropping a folder does not go back to the list")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "iCloud 云盘")).firstMatch.exists, "the dropped folder is still listed")
    }

    func testAFileSearchStepSaysWhichFilesWereReadAndNothingItDidNotLookFor() {
        let app = DemoApp.launch("next-8-step-files")
        let found = app.descendants(matching: .any).matching(identifier: "tasks.files.found")
        let row = { (name: String) in found.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch }
        XCTAssertTrue(row("房屋租赁合同.pdf").waitForExistence(timeout: 10), "the step does not list the files it found")
        XCTAssertTrue(row("房屋租赁合同.pdf").label.contains(SourceText.zh("HimawariChat", "tasks.files.read")), "the file that was read is not marked")
        XCTAssertTrue(row("租车合同.pdf").label.contains(SourceText.zh("HimawariChat", "tasks.files.notOpened")), "the file that was not opened is not marked")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "租、合同")).firstMatch.exists, "the step does not say which words it looked for")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "tasks.files.changed"))).firstMatch.exists, "the step names a condition that was not asked for")
        attachScreenshot("file-search-step", app: app)
    }

    func testAMessageSearchStepShowsWhereItLookedAndEveryLineItRead() {
        let app = DemoApp.launch("next-8-step-messages")
        let lines = app.descendants(matching: .any).matching(identifier: "tasks.messages.line")
        let line = lines.matching(NSPredicate(format: "label CONTAINS %@", "周六下午三点到")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the step does not list the message it found")
        XCTAssertTrue(line.label.contains("王先生") && line.label.contains("搬家小队"), "the line does not say who said it and in which group: \(line.label)")
        XCTAssertTrue(lines.matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "tasks.messages.you"))).firstMatch.exists, "the owner's own line is not marked as theirs")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "tasks.messages.mac"))).firstMatch.exists, "the step does not say it looked on the Mac")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "tasks.messages.macAway"))).firstMatch.exists, "the step says the Mac was away")
        attachScreenshot("message-search-step", app: app)
    }

    func testAMessageSearchStepWithTheMacAwaySaysOnlyTheRecentCopyWasSearched() {
        let app = DemoApp.launch("next-8-step-messages-away")
        let away = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "tasks.messages.macAway"))).firstMatch
        XCTAssertTrue(away.waitForExistence(timeout: 10), "the step does not say the Mac was not connected")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "tasks.messages.recentNone"))).firstMatch.exists, "the step does not say the recent copy had nothing")
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "tasks.messages.line").firstMatch.exists, "a message is listed although none was found")
        attachScreenshot("message-search-step-away", app: app)
    }

    func testTheRemindersPageOffersTheSameThreeAnswers() {
        let app = DemoApp.launch("next-15-her-reminders")
        checkAbility("device_reminder.create", from: "直接做", to: "先问我", in: app)
        checkAbility("device_reminder.create", from: "先问我", to: "直接做", in: app)
        XCTAssertFalse(app.descendants(matching: .any)["ability-calendar.create"].exists, "the reminders page lists an ability of another app")
    }

    private func ability(_ action: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons["ability-\(action)"].firstMatch
    }

    private func checkAbility(_ action: String, from: String, to: String, in app: XCUIApplication) {
        let row = ability(action, in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "\(action) has no choice")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "\(action) can't be scrolled into view")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { shown(row).contains(from) }, "\(action) does not start on \(from): \(shown(row))")
        let option = app.buttons[to].firstMatch
        XCTAssertTrue(DemoApp.tap(row, until: option), "\(action) does not offer \(to)")
        option.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { shown(row).contains(to) }, "\(action) did not switch to \(to): \(shown(row))")
    }

    private func shown(_ row: XCUIElement) -> String {
        row.label + " " + (row.value as? String ?? "")
    }

    func testListeningThatCouldNotStartSaysWhyAndTheUntouchedIntroDoesNot() {
        let start = SourceText.zh("HimawariListenUI", "intro.start")
        let settings = SourceText.zh("HimawariListenUI", "enroll.openSettings")
        let denied = DemoApp.launch("23-listen-1b")
        XCTAssertTrue(denied.buttons[start].waitForExistence(timeout: 10), "the listening page has no \(start) button")
        let reason = denied.staticTexts["listen.start.failure"].firstMatch
        XCTAssertTrue(reason.exists, "listening did not start and the page does not say why")
        XCTAssertEqual(reason.label, SourceText.zh("HimawariListenUI", "enroll.failed.microphone"))
        XCTAssertTrue(denied.buttons[settings].isHittable, "the page asks for microphone access without a way to \(settings)")
        denied.terminate()
        let untouched = DemoApp.launch("23-listen-1")
        XCTAssertTrue(untouched.buttons[start].waitForExistence(timeout: 10), "the listening page has no \(start) button")
        XCTAssertFalse(untouched.staticTexts["listen.start.failure"].exists, "the page reports a failure before anyone started listening")
        XCTAssertFalse(untouched.buttons[settings].exists)
    }

    private static let scrollParts = 5
    private static let pagesOneTestHasTimeFor = 60

    func testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSizePart1() throws { try scrollSettingsPages(part: 0) }
    func testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSizePart2() throws { try scrollSettingsPages(part: 1) }
    func testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSizePart3() throws { try scrollSettingsPages(part: 2) }
    func testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSizePart4() throws { try scrollSettingsPages(part: 3) }
    func testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSizePart5() throws { try scrollSettingsPages(part: 4) }

    private func scrollSettingsPages(part: Int) throws {
        let all = try SourceText.cases(of: "ManageDemoScreen", in: "Sources/HimawariManage/ManageDemo.swift")
        XCTAssertGreaterThan(all.count, 10, "found only \(all.count) settings pages in ManageDemo.swift")
        let scenes = all.enumerated().filter { $0.offset % Self.scrollParts == part }.map(\.element)
        XCTAssertLessThanOrEqual(scenes.count, Self.pagesOneTestHasTimeFor, "one test cannot open \(scenes.count) pages before its Mac's time is up: add a part")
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
            let named = NSPredicate(format: "label == %@", last.label)
            let words = app.staticTexts.matching(named).firstMatch
            let field = [app.secureTextFields, app.textFields].map { $0.matching(named).firstMatch }.first(where: \.exists)
            let target = field ?? words
            let reached = last.frame.height > window.height
                ? DemoApp.scrollUntilBottomOnScreen(target, in: app, swipes: 12)
                : DemoApp.scrollUntilOnScreen(target, in: app, swipes: 12)
            if !reached { attachScreenshot("\(scene) after swiping", app: app) }
            XCTAssertTrue(
                reached,
                "\(scene): \"\(last.label)\" sits below the screen and swiping up never brought it into view: it is at \(target.frame) in \(window), can be touched: \(target.isHittable)"
            )
            print("UI_SCROLL_REACHED \(scene)")
            app.terminate()
        }
    }

    func testTimersShowWhatComesNextFirstPausedOnesLastAndEveryActionSaysWhatItDoes() throws {
        let app = DemoApp.launch("next-9-timers")
        let page = app.collectionViews.firstMatch
        let next = page.staticTexts["到点的"].firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 10), "the timers page does not start with what comes next")
        let paused = page.staticTexts["暂停了"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(paused, in: app), "the paused timer has no group of its own")
        if next.exists { XCTAssertLessThan(next.frame.minY, paused.frame.minY, "paused timers come before the next ones") }
        app.terminate()

        let one = DemoApp.launch("next-9-timer-paused")
        let resume = one.buttons["继续"].firstMatch
        let cancel = one.buttons["撤销"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(cancel, in: one), "a timer's own page has no take-back button")
        XCTAssertTrue(resume.exists, "a paused timer cannot be resumed from its own page")
        XCTAssertLessThan(resume.frame.maxY, cancel.frame.minY, "taking the timer back is not the last action")
        XCTAssertTrue(one.staticTexts["撤销后不再到点，也不能恢复。"].firstMatch.exists, "the take-back button does not say what happens")
        one.terminate()

        let running = DemoApp.launch("next-9-timers-reminders")
        XCTAssertTrue(running.staticTexts["到点的"].firstMatch.waitForExistence(timeout: 10), "the running reminders have no group")
        XCTAssertFalse(running.staticTexts["暂停了"].firstMatch.exists, "a page without paused timers shows an empty paused group")
    }

    func testALongMemoryShowsItsWholeTextAndTheButtonsBelowItAtEveryTextSize() throws {
        let lastSentence = "报销截止是每月二十五号，过了就要等下个月。"
        for size in [nil, DemoApp.largestText] {
            let app = DemoApp.launch("06-memory-detail", textSize: size)
            let text = app.descendants(matching: .any)["memory-detail-text"].firstMatch
            XCTAssertTrue(text.waitForExistence(timeout: 10), "the memory page does not show the memory text")
            XCTAssertTrue(text.label.hasSuffix(lastSentence), "the memory page does not carry the memory's last sentence")
            let textHeight = text.frame.height
            let delete = app.buttons["删除"].firstMatch
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(delete, in: app, swipes: 20), "the delete button under a long memory cannot be scrolled into view")
            if text.exists {
                XCTAssertLessThanOrEqual(text.frame.maxY, delete.frame.minY, "the long memory text runs into the buttons below it")
            }
            XCTAssertGreaterThan(textHeight, delete.frame.height * 5, "the long memory text is cut to a few lines")
            app.terminate()
        }
    }

    func testRecentTidyUpsOpenABatchWithItsUndoAndThePlainMemoryPageHasNone() {
        let app = DemoApp.launch("next-13-memory-tidy-ups")
        let tidyUps = app.buttons["最近的整理"].firstMatch
        XCTAssertTrue(app.navigationBars["记忆"].waitForExistence(timeout: 10), "the memory page did not show")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(tidyUps, in: app), "the memory page has no recent tidy-ups row")
        tidyUps.tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "顺带改了 2 条")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the cascade batch is not listed")
        row.tap()
        let undo = app.buttons["撤回这一批"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(undo, in: app), "the batch page has no undo")
        XCTAssertTrue(app.staticTexts["拿不准，没动"].firstMatch.exists, "the batch page does not separate what it was unsure about")
        app.terminate()
        let plain = DemoApp.launch("05-memory")
        XCTAssertTrue(plain.navigationBars.firstMatch.waitForExistence(timeout: 10), "the memory page did not show")
        XCTAssertTrue(plain.buttons["memory.trash"].firstMatch.waitForExistence(timeout: 10), "the memory page has no trash row")
        XCTAssertFalse(plain.buttons["最近的整理"].firstMatch.exists, "a memory page without batches shows a recent tidy-ups row")
    }

    func testTheMemoryPageListsOnlyTopicsThatHoldSomethingUnderTheSwitchAndEachOpensItsMemoriesNewestFirst() {
        let app = DemoApp.launch("05-memory")
        let topic = { (category: String) in app.buttons["memory.topic.\(category)"].firstMatch }
        XCTAssertTrue(topic("rule").waitForExistence(timeout: 10), "the memory page does not list its topics")
        let remembering = app.switches["记住新的事"].firstMatch
        let trash = app.buttons["memory.trash"].firstMatch
        XCTAssertEqual(remembering.value as? String, "1", "the switch is off although memory is on")
        let shown = [remembering, topic("rule"), topic("preference"), topic("project"), topic("health"), trash]
        XCTAssertEqual(shown.map(\.exists), shown.map { _ in true }, "a row of the memory page is missing")
        let tops = shown.map(\.frame.minY)
        XCTAssertEqual(tops, tops.sorted(), "the switch, the topics and the trash are not in that order")
        XCTAssertTrue(topic("preference").label.contains("3 条"), "the topic does not say how many memories it holds: \(topic("preference").label)")
        XCTAssertFalse(topic("goal").exists, "a topic without memories has a row")
        XCTAssertFalse(app.staticTexts["坐新干线喜欢靠窗"].exists, "a memory is listed before its topic is opened")
        attachScreenshot("memory topics", app: app)
        topic("preference").tap()
        XCTAssertTrue(app.navigationBars["喜好"].waitForExistence(timeout: 5), "the topic did not open its own page")
        let memory = { (text: String) in app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }
        XCTAssertTrue(memory("从家走到车站").waitForExistence(timeout: 5), "the topic does not list its memories")
        XCTAssertLessThan(memory("从家走到车站").frame.minY, memory("坐新干线喜欢靠窗").frame.minY, "a newer memory comes after an older one")
        XCTAssertFalse(memory("对花生过敏").exists, "a memory of another topic is listed")
        memory("坐新干线喜欢靠窗").tap()
        XCTAssertTrue(app.descendants(matching: .any)["memory-detail-text"].firstMatch.waitForExistence(timeout: 5), "the memory did not open")
        app.terminate()

        let paused = DemoApp.launch("next-22-memory-paused")
        let off = paused.switches["记住新的事"].firstMatch
        XCTAssertTrue(off.waitForExistence(timeout: 10), "the switch is missing when nothing is remembered")
        XCTAssertEqual(off.value as? String, "0", "the switch does not show that memory is off")
        XCTAssertTrue(paused.staticTexts["还没有记住的事"].exists, "an empty memory page does not say it is empty")
        XCTAssertFalse(paused.buttons["memory.trash"].exists, "an empty trash has a row")
        XCTAssertFalse(paused.buttons["最近的整理"].exists, "a memory page without tidy-ups has a tidy-ups row")
        attachScreenshot("memory off and empty", app: paused)
    }

    func testSearchingTheMemoryPageLooksThroughEveryTopicAndOpensTheMemoryItself() {
        let app = DemoApp.launch("05-memory")
        XCTAssertTrue(app.buttons["memory.topic.rule"].firstMatch.waitForExistence(timeout: 10), "the memory page does not list its topics")
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5), "the first page of memory has no search field")
        search.tap()
        search.typeText("过敏")
        let found = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "对花生过敏")).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 10), "searching does not find a memory inside a topic")
        XCTAssertFalse(app.buttons["memory.topic.rule"].exists, "the topics are still listed among the results")
        attachScreenshot("memory search", app: app)
        found.tap()
        let text = app.descendants(matching: .any)["memory-detail-text"].firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 5), "a result does not open its memory")
        XCTAssertFalse(app.navigationBars["身体"].exists, "a result opens its topic instead of the memory")
    }

    func testEachMemorySaysWhereItCameFromAndOnlyTheOwnersWordsSayYouSaid() {
        let app = DemoApp.launch("next-22-memory-sources")
        let row = { (text: String) in app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }
        let identity = app.buttons["memory.topic.identity"].firstMatch
        XCTAssertTrue(identity.waitForExistence(timeout: 10), "the memory page did not show")
        identity.tap()
        XCTAssertTrue(row("对花生过敏").waitForExistence(timeout: 10), "the memory page did not show")
        XCTAssertTrue(row("对花生过敏").label.contains("你说的"), "the owner's own words are not marked as said by the owner")
        XCTAssertTrue(row("住在东京北区").label.contains("你给的文件"), "a memory from a file does not say so")
        app.navigationBars.buttons.firstMatch.tap()
        let preference = app.buttons["memory.topic.preference"].firstMatch
        XCTAssertTrue(preference.waitForExistence(timeout: 5), "going back did not show the topics")
        preference.tap()
        XCTAssertTrue(row("去大阪的航班").waitForExistence(timeout: 5), "the memory from a mail is not under its topic")
        XCTAssertTrue(row("去大阪的航班").label.contains("来自邮件"), "a memory from a mail does not say so")
        XCTAssertFalse(row("去大阪的航班").label.contains("你说的"), "a memory from a mail is shown as said by the owner")
        app.terminate()
        let mail = DemoApp.launch("next-22-memory-from-mail")
        XCTAssertTrue(mail.descendants(matching: .any)["memory-detail-text"].firstMatch.waitForExistence(timeout: 10), "the memory from a mail did not open")
        XCTAssertFalse(mail.descendants(matching: .any)["memory-file-batch"].firstMatch.exists, "a memory from a mail offers a file to open")
    }

    func testAMemoryFromAFileOpensThatFilesMemoriesWithAnUndo() {
        let app = DemoApp.launch("next-22-memory-from-file")
        let file = app.descendants(matching: .any)["memory-file-batch"].firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10), "the memory does not name the file it came from")
        file.tap()
        XCTAssertTrue(app.navigationBars["记忆导出.md"].firstMatch.waitForExistence(timeout: 10), "the file page is not titled with the file")
        XCTAssertTrue(app.buttons["memory-file-undo"].firstMatch.exists, "the file page has no undo")
        XCTAssertFalse(app.staticTexts["对花生过敏"].firstMatch.exists, "the file page lists a memory that did not come from the file")
        app.terminate()
        let direct = DemoApp.launch("next-22-memory-file")
        XCTAssertTrue(direct.buttons["memory-file-undo"].firstMatch.waitForExistence(timeout: 10), "opening the file's batch from the chat does not show the file page")
    }

    func testRecheckedSourcesListWhereEachMemoryCameFromWithAnUndo() {
        let app = DemoApp.launch("next-22-memory-recheck")
        XCTAssertTrue(app.buttons["memory-recheck-undo"].firstMatch.waitForExistence(timeout: 10), "the recheck page has no undo")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }
        XCTAssertTrue(line("来自邮件").exists, "the recheck page does not say which memory came from a mail")
        XCTAssertTrue(line("你说的").exists, "the recheck page does not say which memory the owner said")
    }

    func testTheDeveloperAppPageComparesBuildsAndOpensAHangDownToItsFrames() {
        let app = DemoApp.launch("next-14-her-developer-app")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("iPhone 滚动掉帧 · 12 月 7 日").waitForExistence(timeout: 10), "the app page does not lead with the iPhone's latest day")
        XCTAssertTrue(line("目标 < 5 ms/s").exists, "the app page does not say the target")
        XCTAssertTrue(app.descendants(matching: .any)["developer.timeline"].firstMatch.exists, "the app page has no MetricKit line")
        XCTAssertTrue(line("太短不判断").exists, "a page scrolled for a few seconds is judged")
        XCTAssertTrue(line("等苹果的数").exists, "a build Apple has not measured yet does not say so")
        let worse = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "比上一版多", "比上一版多"))
        XCTAssertTrue(worse.firstMatch.exists, "a build that got worse is not compared with the one before")
        XCTAssertEqual(worse.count, 1, "a build that did not get worse is marked worse")
        let hangs = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "卡死")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(hangs, in: app), "the app page has no hang line")
        hangs.tap()
        let hang = line("BubbleLayout.place(_:)")
        XCTAssertTrue(hang.waitForExistence(timeout: 10), "the hang line does not list hangs by the frame they stuck in")
        XCTAssertTrue(line("没带调用栈").exists, "a hang without a call stack is not said to have none")
        hang.tap()
        XCTAssertTrue(app.staticTexts["卡住时主线程在做什么"].firstMatch.waitForExistence(timeout: 10), "a hang does not open its call stack")
        XCTAssertTrue(line("libsystem_kernel.dylib").exists, "system frames are not shown by library")
        XCTAssertTrue(line("BubbleLayout.swift:88").exists, "our own frame has no file and line")
    }

    func testARunPageShowsItsTimeAndWaterfallAndEachRowOpensItsStep() {
        let app = DemoApp.launch("next-14-her-developer-run")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("明天适合去镰仓吗").waitForExistence(timeout: 10), "the run page does not show its question")
        XCTAssertFalse(app.buttons["developer.range"].firstMatch.exists, "a single run shows a time range it does not use")
        XCTAssertTrue(line("明天晴，适合去").exists, "the run page does not show its answer")
        XCTAssertTrue(line("用时 9.0 秒").exists, "the run page does not say how long it took")
        XCTAssertTrue(line("另外等你批准 1.0 秒").exists, "the time waiting for approval is not set apart")
        let tool = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "web_search")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(tool, in: app), "the waterfall has no tool row")
        tool.tap()
        XCTAssertTrue(app.staticTexts["输入"].firstMatch.waitForExistence(timeout: 10), "a tool row does not open its input")
        XCTAssertTrue(app.staticTexts["输出"].firstMatch.exists, "a tool step does not show its output")
        XCTAssertFalse(app.buttons["developer.range"].firstMatch.exists, "a single step shows a time range it does not use")
    }

    func testWhatWasSentOpensPartByPart() {
        let app = DemoApp.launch("next-14-her-developer-run-sent")
        let history = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "以前的对话")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(history, in: app), "the context has no part for earlier messages")
        history.tap()
        let owner = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "你说的话")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(owner, in: app), "a context part does not open to its items")
        let materials = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "以前各轮附的资料")).firstMatch
        let environment = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "运行环境说明")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(materials, in: app), "earlier messages do not list the material earlier turns carried")
        XCTAssertFalse(environment.exists, "the kinds of earlier material show before their row is opened")
        materials.tap()
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(environment, in: app), "earlier material does not open to its kinds")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "时间")).firstMatch, in: app), "earlier material does not list every kind")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(materials, in: app), "the earlier material row scrolls away")
        materials.tap()
        XCTAssertFalse(environment.waitForExistence(timeout: 2), "earlier material does not close again")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(history, in: app), "the earlier messages row is gone after closing its material")
        history.tap()
        XCTAssertFalse(owner.waitForExistence(timeout: 2), "a context part does not close again")
    }

    func testEarlierMaterialListsEachKindAndOpensItsText() {
        let app = DemoApp.launch("next-14-her-developer-step-materials")
        let environment = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "运行环境说明")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(environment, in: app), "earlier material does not list its kinds")
        XCTAssertEqual(environment.label, "运行环境说明", "VoiceOver reads the numbers of a context row as part of its name")
        XCTAssertEqual(environment.value as? String, "部分命中，856 token，占 0.7%", "VoiceOver reads the numbers of a context row without saying what they are")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "时间")).firstMatch, in: app), "earlier material leaves a kind out")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "web_search")).firstMatch.exists, "a part that was not opened shows its items")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(environment, in: app), "the environment row scrolls away")
        environment.tap()
        XCTAssertTrue(app.staticTexts["原文"].firstMatch.waitForExistence(timeout: 10), "a kind of earlier material does not open its text")
    }

    func testToolDefinitionsShowWhichStayAndWhichCanBeLoaded() {
        let app = DemoApp.launch("next-14-her-developer-step-tools")
        let element = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }
        let definitions = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "工具定义")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(definitions, in: app), "the step has no tool definitions row")
        XCTAssertTrue(definitions.label.contains("常驻 8 个"), "the row does not say how many tools stay: \(definitions.label)")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(element("追加在末尾"), in: app), "the row does not say how a found tool is loaded")
        let loadable = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "可按需加载 10 个")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(loadable, in: app), "the row does not say how many tools can be loaded")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(element("rule_create"), in: app), "the loadable tools are not listed")
        XCTAssertTrue(DemoApp.scrollBackUntilOnScreen(loadable, in: app), "the loadable row scrolls away")
        loadable.tap()
        XCTAssertFalse(element("rule_create").waitForExistence(timeout: 2), "the loadable tools do not close again")
    }

    func testToolDefinitionsRecordedWithoutLoadingClaimNothingAboutIt() {
        let app = DemoApp.launch("next-14-her-developer-step")
        let definitions = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "工具定义")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(definitions, in: app), "the step has no tool definitions row")
        XCTAssertFalse(definitions.label.contains("常驻"), "a call without a loading record claims which tools stay")
        definitions.tap()
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "web_search")).firstMatch, in: app), "the tool definitions do not open")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "可按需加载")).firstMatch.exists, "a call without a loading record offers loadable tools")
    }

    func testTheCachePageSplitsMissedMoneyByCauseAndLeadsToEachMiss() {
        let app = DemoApp.launch("next-14-her-developer-cache")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("可以避免的重算").waitForExistence(timeout: 10), "the cache page does not lead with the money that could have been saved")
        XCTAssertTrue(line("目标 $0").exists, "the cache page does not say the target for avoidable recomputing")
        let rate = app.descendants(matching: .any)["developer.timeline"].firstMatch
        XCTAssertTrue((rate.value as? String ?? "").contains("56%"), "VoiceOver cannot read the daily hit rate line")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(line("缓存能留多久"), in: app), "the cache page does not say how long the provider keeps the cache")
        XCTAssertTrue(line("1 小时").exists, "the retention is not the tier the provider reported")
        let expired = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "缓存过期")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(expired, in: app), "the cache page has no row for expired caches")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "压缩请求没读到缓存")).firstMatch.exists, "compaction requests have no row of their own")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "第一次发的新内容")).firstMatch.exists, "new content that can never be cached opens a list of problems")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "换了模型")).firstMatch.exists, "a cause with nothing behind it opens")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(line("两轮之间续缓存"), in: app), "the cache page does not show what keeping the cache warm cost")
        DemoApp.scrollUntilOnScreen(expired, in: app)
        expired.tap()
        XCTAssertTrue(app.staticTexts["每一次，从新到旧"].firstMatch.waitForExistence(timeout: 10), "a cause does not open its own list")
        let call = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "重算")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(call, in: app), "the list does not show each miss")
        call.tap()
        XCTAssertTrue(app.staticTexts["从哪一段开始不一样"].firstMatch.waitForExistence(timeout: 10), "a miss does not open its comparison")
        XCTAssertTrue(line("变了").exists, "the comparison does not say which part changed")
        let changed = app.staticTexts["变了什么"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(changed, in: app), "the comparison does not show what changed")
        let now = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND value CONTAINS %@", "这一次", "10:02:00")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(now, in: app), "VoiceOver does not read the changed text under its label")
    }

    func testACleanCachePageHasNothingToAvoidAndOpensNoCause() {
        let app = DemoApp.launch("next-14-her-developer-cache-clean")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("可以避免的重算").waitForExistence(timeout: 10), "the clean cache page does not lead with the avoidable money")
        XCTAssertTrue(line("$0.00").exists, "nothing was missed but the avoidable money is not zero")
        let expired = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "缓存过期")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(expired, in: app), "the clean cache page leaves out a cause row")
        for cause in ["缓存过期", "发过的内容被改写", "换了模型", "压缩请求没读到缓存", "第一次发的新内容"] {
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", cause)).firstMatch.exists, "\(cause) opens a list with nothing in it")
        }
        XCTAssertFalse(line("两轮之间续缓存").exists, "a keepalive row shows when nothing kept the cache warm")
    }

    func testTheMoneyPageFollowsTheColumnYouTapAndDrawsTheMonthAgainstItsCap() {
        let app = DemoApp.launch("next-14-her-developer-money")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("没超过上限").waitForExistence(timeout: 10), "the money page does not say whether the month stays under its cap")
        XCTAssertTrue(app.staticTexts["这 7 天里，谁花的"].firstMatch.exists, "the money page does not split who spent it")
        XCTAssertFalse(app.descendants(matching: .any)["developer.budget"].firstMatch.exists, "the daily view already draws the month")
        let backs = app.navigationBars.buttons.count
        let columns = app.descendants(matching: .any)["developer.columns"].firstMatch
        let december18 = CGVector(dx: 0.71, dy: 0.7)
        columns.coordinate(withNormalizedOffset: december18).tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "12 月")).firstMatch.waitForExistence(timeout: 10), "tapping a day does not list that day")
        XCTAssertFalse(app.staticTexts["这 7 天里，谁花的"].firstMatch.exists, "tapping a day keeps listing the whole range")
        XCTAssertEqual(app.navigationBars.buttons.count, backs, "tapping a day opened another page")
        app.buttons["本月累计"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["developer.budget"].firstMatch.waitForExistence(timeout: 10), "the month view has no month chart")
        let cache = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "重算以前的内容")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(cache, in: app), "the money page does not lead to the cache page")
        cache.tap()
        XCTAssertTrue(line("没到底线 85%").waitForExistence(timeout: 10), "the cache row does not open the cache page")
    }

    func testTheServerPageShowsReleasesAndMachineLoadAndOpensOneRelease() {
        let app = DemoApp.launch("next-14-her-developer-server")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("已合并没上线").waitForExistence(timeout: 10), "the server page does not say what is merged but not live")
        XCTAssertTrue(line("可用时间").exists, "the server page does not say how long it was up")
        XCTAssertTrue(line("上线失败").exists, "a failed deploy is not listed")
        let cpu = line("CPU")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(cpu, in: app), "the server page has no CPU chart")
        XCTAssertTrue(app.descendants(matching: .any)["developer.timeline"].firstMatch.exists, "the machine load is not drawn")
        let broken = line("要重新授权")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(broken, in: app), "a connection that needs signing in again is not shown")
        let release = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "2026.1214.1")).firstMatch
        XCTAssertTrue(DemoApp.scrollBackUntilOnScreen(release, in: app), "the live release is not listed")
        release.tap()
        XCTAssertTrue(line("这一版期间的轮次").waitForExistence(timeout: 10), "a release does not open its page")
        XCTAssertFalse(app.buttons["developer.range"].firstMatch.exists, "one release shows a time range it does not use")
    }

    func testTheRecallPageSplitsQuestionsByKindAndOpensTheWrongOnes() {
        let app = DemoApp.launch("next-14-her-developer-recall")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("10 道错了 3 道").waitForExistence(timeout: 10), "the recall page does not lead with the kind it gets wrong most")
        let direct = line("直接问")
        XCTAssertTrue(direct.exists, "the recall page has no line for plain questions")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "直接问")).firstMatch.exists, "a kind with nothing wrong opens an empty list")
        let inferred = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "没直说，要自己联想")).firstMatch
        XCTAssertTrue(inferred.exists, "the kind with wrong answers cannot be opened")
        inferred.tap()
        XCTAssertTrue(line("上次去大阪住哪家").waitForExistence(timeout: 10), "a kind does not open its wrong questions")
    }

    func testTheFailedPageTellsFailedCallsFromBlockedOnesAndAReasonListsEachCall() {
        let app = DemoApp.launch("next-14-her-developer-failed")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        let failed = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "网站没打开")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(failed, in: app), "a failure reason is not listed")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(line("被拦下的原因"), in: app), "blocked calls are not told apart from failed ones")
        XCTAssertTrue(DemoApp.scrollBackUntilOnScreen(failed, in: app), "the failure reason went away")
        failed.tap()
        XCTAssertTrue(line("不用管：出错的 1 轮最后都办成了").waitForExistence(timeout: 10), "a reason does not say first whether it needs a look")
        let step = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "联网搜索: 附近的牙医")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(step, in: app), "a reason does not list what it was doing each time")
        step.tap()
        XCTAssertTrue(line("没成：网站没打开").waitForExistence(timeout: 10), "a failed step does not say in plain words what went wrong")
        let raw = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "报错原文")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(raw, in: app), "the raw error cannot be opened from its step")
        app.terminate()

        let none = DemoApp.launch("next-14-her-developer-toolerror-none")
        XCTAssertTrue(none.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "这段时间没有")).firstMatch.waitForExistence(timeout: 10), "a reason with no calls is not empty")
        XCTAssertFalse(none.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "这一轮最后")).firstMatch.exists, "a reason with no calls shows another reason's calls")
    }

    func testTheProactiveAndErrandPagesCountWhatReallyHappened() {
        let app = DemoApp.launch("next-14-her-developer-proactive")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("看了 53 件事，开口 8 次").waitForExistence(timeout: 10), "the proactive page does not say how much it looked at and how often it spoke")
        XCTAssertTrue(line("来了邮件").exists, "the proactive page does not say why it spoke")
        let reviews = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "自己回顾")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(reviews, in: app), "the proactive page has no line for its own reviews")
        reviews.tap()
        XCTAssertTrue(line("连着 6 次没开口").waitForExistence(timeout: 10), "the reviews do not open their own list")
        app.terminate()

        let errands = DemoApp.launch("next-14-her-developer-errands")
        let entry = { (text: String) in errands.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(entry("撤回没撤成 2 次").waitForExistence(timeout: 10), "the errand page does not lead with what keeps failing")
        XCTAssertTrue(entry("问过你 4 次，你都同意了").exists, "the errand page does not count only what it asked face to face")
        errands.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "改文件")).firstMatch.tap()
        XCTAssertTrue(entry("没撤成 · 后来又改过").waitForExistence(timeout: 10), "a kind of errand does not open what it did each time")
    }

    func testACalmDeveloperPageListsNothingAndTooFewRunsAreNotJudged() {
        let app = DemoApp.launch("next-14-her-developer-calm")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("都正常，没有要看的").waitForExistence(timeout: 10), "a calm page does not say so")
        XCTAssertTrue(app.descendants(matching: .any)["developer.verdict.good"].firstMatch.exists, "a calm page is not marked good")
        XCTAssertFalse(line("件要看").exists, "a calm page still counts things to look at")
        XCTAssertFalse(line("没撤成").exists, "a calm page still lists a problem")
        app.terminate()

        let few = DemoApp.launch("next-14-her-developer-ttft-few")
        XCTAssertTrue(few.descendants(matching: .any)["developer.verdict.unsure"].firstMatch.waitForExistence(timeout: 10), "three runs are enough to be judged")
        XCTAssertFalse(few.descendants(matching: .any)["developer.verdict.bad"].firstMatch.exists, "three runs are judged bad")
        XCTAssertEqual(few.buttons["developer.range"].firstMatch.value as? String, "24 小时", "the range button does not say the range the page really covers")
        XCTAssertFalse(few.staticTexts["最慢的"].exists, "a page with no slow run lists the slowest")
    }

    func testARunSwitchesToWhatWasSentWithoutOpeningAnotherPage() {
        let app = DemoApp.launch("next-14-her-developer-run")
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        let sent = app.buttons["发给模型的内容"].firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 10), "a run cannot switch to what was sent")
        XCTAssertFalse(line("按发送顺序").exists, "a run starts on what was sent")
        sent.tap()
        XCTAssertTrue(line("模型 第 1 次，按发送顺序").waitForExistence(timeout: 10), "switching does not show what was sent")
        let second = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "模型 第 2 次")).firstMatch
        second.tap()
        XCTAssertTrue(line("模型 第 2 次，按发送顺序").waitForExistence(timeout: 10), "picking another call does not show that call")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["每一轮"].firstMatch.waitForExistence(timeout: 10), "switching inside a run piled up pages to go back through")
    }

    func testTheDeveloperEntryShowsOnlyWhenTheServerAnswersAndOpensTheOverviewAndStatus() {
        let app = DemoApp.launch("next-3-her-settings")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the settings page has no list")
        let entry = page.buttons["开发者"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(entry, in: app), "an operator instance shows no developer entry")
        entry.tap()
        let line = { (text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        XCTAssertTrue(line("6 件要看").waitForExistence(timeout: 10), "the developer page does not say how much needs a look")
        XCTAssertTrue(app.descendants(matching: .any)["developer.verdict.bad"].firstMatch.exists, "the developer page is not marked bad")
        XCTAssertEqual(app.buttons["developer.range"].firstMatch.value as? String, "7 天", "the developer page does not say its time range")
        let speed = app.buttons["developer.tile.ttft"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(speed, in: app), "the developer page has no speed tile")
        XCTAssertTrue(app.buttons["developer.tile.money"].firstMatch.exists, "the developer page has no money tile")
        speed.tap()
        XCTAssertTrue(line("慢在用工具").waitForExistence(timeout: 10), "the speed tile does not open its page")
        XCTAssertFalse(app.descendants(matching: .any)["developer.scatter.picked"].firstMatch.exists, "a run is picked before any dot is tapped")
        let scatter = app.descendants(matching: .any)["developer.scatter"].firstMatch
        XCTAssertTrue((scatter.value as? String ?? "").contains("39 轮，13 轮超过 10 秒"), "VoiceOver does not hear what the first-text chart shows")
        scatter.tap()
        XCTAssertTrue(app.descendants(matching: .any)["developer.scatter.picked"].firstMatch.waitForExistence(timeout: 10), "tapping a dot does not show that run")
        app.navigationBars.buttons.firstMatch.tap()
        let failures = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "有轮次失败")).firstMatch
        XCTAssertTrue(DemoApp.scrollBackUntilOnScreen(failures, in: app), "the failed runs are not one of the things to look at")
        failures.tap()
        let cause = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "模型服务限流（429）")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(cause, in: app), "the failed page does not group failures by cause")
        cause.tap()
        XCTAssertTrue(line("涉及版本").waitForExistence(timeout: 10), "the cause page does not say which versions it hit")
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()
        let all = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "全部轮次")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(all, in: app), "the developer page has no line for all runs")
        all.tap()
        let mine = app.buttons["回你的"].firstMatch
        XCTAssertTrue(mine.waitForExistence(timeout: 10), "the runs page cannot keep only the runs that answered")
        XCTAssertTrue(line("新邮件：你的订单已发货").exists, "the runs page does not start with every run")
        mine.tap()
        XCTAssertTrue(line("上次说的那本书叫什么").waitForExistence(timeout: 10), "the filter dropped a run that answered")
        XCTAssertFalse(line("新邮件：你的订单已发货").exists, "the filter still lists a run it did on its own")
        app.navigationBars.buttons.firstMatch.tap()
        let status = app.buttons["服务器状态"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(status, in: app), "the developer page has no server status row")
        XCTAssertFalse(app.buttons["后台办事"].exists, "the developer page still links to the removed background work settings")
        status.tap()
        XCTAssertTrue(app.staticTexts["一切正常"].firstMatch.waitForExistence(timeout: 10), "the server status page did not open from the developer page")
        app.terminate()

        let owner = DemoApp.launch("next-14-her-no-developer")
        let ownerPage = owner.collectionViews.firstMatch
        XCTAssertTrue(ownerPage.waitForExistence(timeout: 10), "the Himawari page has no list")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(ownerPage.buttons["设置"].firstMatch, in: owner), "the settings entry is missing")
        XCTAssertFalse(ownerPage.buttons["开发者"].exists, "an instance without the developer operation shows the developer entry")
        ownerPage.buttons["设置"].firstMatch.tap()
        let about = owner.buttons["关于"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(about, in: owner), "the about entry is missing")
        XCTAssertFalse(owner.buttons["开发者"].exists, "an instance without the developer operation shows the developer entry in settings")
        about.tap()
        let service = owner.buttons["about-service"].firstMatch
        XCTAssertTrue(service.waitForExistence(timeout: 10), "the about page has no service status")
        XCTAssertTrue(DemoApp.tap(service, until: owner.staticTexts["一切正常"].firstMatch), "the service row does not open the server status")
    }

    func testTheAboutPageSaysWhatIsWrongWithTheServiceAndStaysQuietWhenNothingIs() {
        let row = { (scene: String) -> (XCUIApplication, XCUIElement) in
            let app = DemoApp.launch(scene)
            return (app, app.buttons["about-service"].firstMatch)
        }
        let reads = { (element: XCUIElement, text: String) -> Bool in
            let shown = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", text), object: element)
            return XCTWaiter().wait(for: [shown], timeout: 10) == .completed
        }

        let keep = { (app: XCUIApplication, name: String) in
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = name
            shot.lifetime = .keepAlways
            self.add(shot)
        }

        let (slow, slowRow) = row("next-23-her-about-recall-pick-slow")
        XCTAssertTrue(reads(slowRow, "能用，1 处不正常"), "one failing part is not counted: \(slowRow.label)")
        XCTAssertTrue(slowRow.label.contains("挑旧对话超时"), "the row does not say what failed: \(slowRow.label)")
        keep(slow, "about-recall-pick-slow")
        XCTAssertTrue(DemoApp.tap(slowRow, until: slow.staticTexts["挑旧对话不正常"].firstMatch), "the row does not open the details")
        keep(slow, "status-recall-pick-slow")
        slow.terminate()

        let (busy, busyRow) = row("next-23-her-about-processor-busy")
        XCTAssertTrue(reads(busyRow, "正常"), "the busy scene never loaded: \(busyRow.label)")
        XCTAssertFalse(busyRow.label.contains("不正常"), "a busy processor is called a problem: \(busyRow.label)")
        keep(busy, "about-processor-busy")
        XCTAssertTrue(DemoApp.tap(busyRow, until: busy.staticTexts["一切正常"].firstMatch), "a busy processor is not all normal in the details")
        keep(busy, "status-processor-busy")
        busy.terminate()

        let (down, downRow) = row("next-23-her-about-model-down")
        XCTAssertTrue(reads(downRow, "现在不能回答"), "a refused model does not say it cannot answer: \(downRow.label)")
        keep(down, "about-model-down")
    }

    func testServerStatusShowsBackgroundMemoryUpkeepAndOpensWhatWaitsRetriesAndTheTidyUps() {
        let line = { (app: XCUIApplication, text: String) in
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch
        }
        let app = DemoApp.launch("next-10-her-server-status")
        XCTAssertTrue(app.staticTexts["一切正常"].firstMatch.waitForExistence(timeout: 10), "the server status page did not open")
        let row = app.buttons["server-status-memory-background"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "the services list has no background memory upkeep row")
        XCTAssertTrue(row.label.contains("记忆后台整理") && row.label.contains("正常"), "the upkeep row does not read normal: \(row.label)")
        row.tap()
        XCTAssertTrue(app.staticTexts["等着做"].firstMatch.waitForExistence(timeout: 10), "the upkeep row does not open its detail")
        XCTAssertTrue(line(app, "在跑，没有积压").exists, "a normal upkeep page does not say it runs with no backlog")
        XCTAssertTrue(line(app, "0 条").exists, "the linked changes line does not say none wait")
        XCTAssertFalse(app.staticTexts["等着重试"].exists, "a normal upkeep page lists retries")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "有积压")).firstMatch.exists, "a normal upkeep page calls it a backlog")
        let tidyUps = app.buttons["memory-background-tidy-ups"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(tidyUps, in: app), "the upkeep page has no way to the tidy-ups")
        tidyUps.tap()
        XCTAssertTrue(app.navigationBars["最近的整理"].waitForExistence(timeout: 10), "the tidy-ups link does not open the recent tidy-ups")
        let batch = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "顺带改了 2 条")).firstMatch
        XCTAssertTrue(batch.waitForExistence(timeout: 5), "the recent tidy-ups do not list the batch")
        XCTAssertTrue(DemoApp.tap(batch, until: app.staticTexts["拿不准，没动"].firstMatch), "a tidy-up does not open its batch")
        app.terminate()

        let stopped = DemoApp.launch("next-17-her-server-status-memory-stopped")
        XCTAssertTrue(stopped.staticTexts["记忆后台整理没在跑"].firstMatch.waitForExistence(timeout: 10), "a stopped upkeep is not named at the top of the server status page")
        XCTAssertTrue(line(stopped, "回答不受影响").exists, "the server status page does not say answers are unaffected")
        let stoppedRow = stopped.buttons["server-status-memory-background"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(stoppedRow, in: stopped), "the stopped upkeep row is missing")
        XCTAssertTrue(stoppedRow.label.contains("没在跑"), "the stopped upkeep row does not say it is not running: \(stoppedRow.label)")
        stopped.terminate()

        let retry = DemoApp.launch("next-17-memory-background-retry")
        XCTAssertTrue(retry.staticTexts["等着重试"].firstMatch.waitForExistence(timeout: 10), "a refused linked change is not listed as waiting to retry")
        XCTAssertTrue(line(retry, "模型网关拒绝了请求").exists, "the retry does not say why it failed")
        XCTAssertTrue(line(retry, "没花钱").exists, "the retry does not say nothing was paid")
        retry.terminate()

        let backlog = DemoApp.launch("next-17-memory-background-backlog")
        XCTAssertTrue(backlog.staticTexts["有积压，正在做"].firstMatch.waitForExistence(timeout: 10), "a backlog being worked on is not said so")
        XCTAssertTrue(line(backlog, "3 条").exists, "the backlog does not count the waiting linked changes")
        XCTAssertFalse(backlog.staticTexts["等着重试"].exists, "a backlog with no failures lists retries")
        let none = backlog.buttons["memory-background-tidy-ups"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(none, in: backlog), "the backlog page has no way to the tidy-ups")
        XCTAssertTrue(DemoApp.tap(none, until: backlog.staticTexts["最近没有整理过"].firstMatch), "without any tidy-up the page does not say so")
    }

    func testTheMemoryPageListsEachSkippedMessageAsAWayBackAndSaysSoWhenNoneWasSkipped() {
        let app = DemoApp.launch("next-14-her-developer")
        let line = { (app: XCUIApplication, text: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch }
        let machine = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "App、服务器、模型服务")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(machine, in: app), "the developer page has no line for the machines")
        machine.tap()
        let entry = line(app, "记忆整理")
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "the machine page has no memory consolidation line")
        entry.tap()
        XCTAssertTrue(app.staticTexts["最近几次"].firstMatch.waitForExistence(timeout: 10), "the memory consolidation line does not open its page")
        XCTAssertTrue(line(app, "补整理 12-09 至 12-10").exists, "the page does not list recent consolidations")
        let skipped = app.buttons["developer.skippedMessage"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(skipped, in: app), "a skipped message is not a row that opens")
        XCTAssertTrue(skipped.label.contains("12-10 03:12 你发的一条消息"), "the skipped row does not say when the message was sent")
        XCTAssertTrue(skipped.label.contains("msg_7e9f…a1"), "the skipped row does not show which message it was")
        XCTAssertTrue(line(app, "点一条回到对话里的那句话").exists, "the page does not say what tapping a skipped message does")
        app.terminate()

        let clean = DemoApp.launch("next-14-her-developer-memory-clean")
        XCTAssertTrue(clean.staticTexts["最近几次"].firstMatch.waitForExistence(timeout: 10), "the memory consolidation page did not open")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(line(clean, "没有跳过的消息"), in: clean), "the page does not say nothing was skipped")
        XCTAssertFalse(clean.buttons["developer.skippedMessage"].exists, "a page with nothing skipped still shows a skipped row")
        XCTAssertFalse(line(clean, "你发的一条消息").exists, "a page with nothing skipped still names a message")
    }

    func testTheAboutPageListsWhatChangedEachDayInPlainWords() throws {
        let newest = try SourceText.newestChanges()
        let app = DemoApp.launch("next-14-her-no-developer")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the Himawari page has no list")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.buttons["设置"].firstMatch, in: app), "the settings entry is missing")
        page.buttons["设置"].firstMatch.tap()
        let about = app.buttons["关于"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(about, in: app), "the about entry is missing")
        about.tap()
        let row = app.buttons["更新内容"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the about page has no what's-new row")
        row.tap()
        XCTAssertTrue(app.navigationBars["更新内容"].firstMatch.waitForExistence(timeout: 10), "the what's-new page did not open")
        let heading = app.staticTexts.matching(NSPredicate(format: "label IN %@", newest.headings)).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 10), "the what's-new page does not start with the newest day: \(newest.headings)")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.staticTexts[newest.note].firstMatch, in: app), "the newest day does not show its note: \(newest.note)")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'feat' OR label BEGINSWITH 'fix'")).firstMatch.exists, "a commit-style line reached the what's-new page")
    }

    func testWhatYouTypedIntoAMemoryIsStillThereAfterGoingBackWithoutSaving() {
        let original = "坐新干线喜欢靠窗"
        let app = DemoApp.launch("18-memory-more-1-edit")
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND value BEGINSWITH %@", "改一改", original)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the edit page does not start with the memory's own text")
        XCTAssertEqual(field.value as? String, original, "the edit page adds something nobody typed")
        let added = "zq9"
        field.tap()
        field.typeText(added)
        let typed = field.value as? String ?? ""
        XCTAssertTrue(typed.contains(added), "typing did not reach the text field")
        app.navigationBars.buttons.firstMatch.tap()
        let topic = app.buttons["memory.topic.preference"].firstMatch
        XCTAssertTrue(topic.waitForExistence(timeout: 5), "going back did not show the memory page")
        topic.tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", original)).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app), "going back did not show the memory with its own text")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", added)).firstMatch.exists, "the memory itself changed although nothing was saved")
        row.tap()
        let edit = app.buttons["改一改"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(edit, in: app), "the memory has no edit button")
        edit.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the edit page did not open again")
        XCTAssertEqual(field.value as? String, typed, "what was typed is gone after going back")
    }
}
