import XCTest

@MainActor
final class LooksTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testThePencilOpensTheLooksAndOneTapChangesIt() {
        let app = DemoApp.launch("looks-1-her")
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(portrait.waitForExistence(timeout: 10), "the portrait cannot be tapped to change the look")
        XCTAssertEqual(portrait.label, AppStrings.manage("changeLook"))
        portrait.tap()
        let cat = app.buttons["look.cat"].firstMatch
        let robot = app.buttons["look.robot"].firstMatch
        XCTAssertTrue(robot.waitForExistence(timeout: 10), "the sheet does not show the looks")
        XCTAssertTrue(cat.isSelected)
        XCTAssertFalse(robot.isSelected)
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("the looks to choose from", app: app)
        for unfinished in ["拍一样东西", "说一句，换个新的"] {
            XCTAssertFalse(app.buttons[unfinished].exists, "\(unfinished) is shown before it works")
        }
        robot.tap()
        XCTAssertTrue(app.waitFor(5) { robot.isSelected && !cat.isSelected }, "one tap did not change the look")
        attachScreenshot("the looks after choosing the robot", app: app)
    }

    func testAServerWithoutLooksShowsNoPencil() {
        let app = DemoApp.launch("next-3-her")
        XCTAssertTrue(app.descendants(matching: .any)["her.portrait.working"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["her.look"].exists, "the pencil shows although there is nothing to choose from")
    }

    func testTheFirstLookPageStartsWithTheSunflowerAndOneTapOpensTheChat() {
        let app = DemoApp.launch("looks-2-first")
        let done = app.buttons["look.first.done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "someone new is not asked what Himawari looks like")
        XCTAssertTrue(app.buttons["look.sunflower"].firstMatch.isSelected)
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("the first look page", app: app)
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "one tap did not leave the first look page")
        XCTAssertTrue(app.composer.waitForExistence(timeout: 10), "the chat is not behind the first look page")
    }

    func testTheFirstLookPageFitsAtTheLargestTextSize() {
        let app = DemoApp.launch("looks-2-first", textSize: DemoApp.largestText)
        let done = app.buttons["look.first.done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        XCTAssertTrue(done.isHittable, "the button is out of reach at the largest text size")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.buttons["look.sunflower"].firstMatch, in: app), "the looks are out of reach at the largest text size")
        attachScreenshot("the first look page at the largest text size", app: app)
    }

    private func openCamera(_ scene: String, appearance: String = "light") -> XCUIApplication {
        let app = DemoApp.launch(scene, appearance: appearance)
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(portrait.waitForExistence(timeout: 10))
        portrait.tap()
        let take = app.buttons["look.from-photo"].firstMatch
        XCTAssertTrue(take.waitForExistence(timeout: 10), "the looks do not offer to take a photo")
        attachScreenshot("\(scene): the looks with the photo button", app: app)
        take.tap()
        XCTAssertTrue(app.buttons["look.camera.shutter"].firstMatch.waitForExistence(timeout: 10), "the camera did not open")
        return app
    }

    private func shoot(_ app: XCUIApplication) {
        let shutter = app.buttons["look.camera.shutter"].firstMatch
        XCTAssertTrue(app.waitFor(10) { shutter.isEnabled }, "the shutter cannot be pressed")
        shutter.tap()
    }

    func testAMugComesAliveAndOnlyKeepingItChangesTheLook() {
        let app = openCamera("looks-6-from-photo")
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("aiming at the mug", app: app)
        shoot(app)
        let agree = app.buttons["look.ask.agree"].firstMatch
        let asked = agree.waitForExistence(timeout: 10)
        attachScreenshot("asking before the first photo is sent", app: app)
        XCTAssertTrue(asked, "the first photo is sent without asking")
        let framed = app.buttons["look.thing.1"].firstMatch
        XCTAssertTrue(framed.isSelected && framed.isHittable, "the question speaks of a frame that is not on the photo")
        agree.tap()
        let keep = app.buttons["look.camera.keep"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 20), "the mug did not come alive")
        Thread.sleep(forTimeInterval: 2)
        attachScreenshot("the mug came alive", app: app)
        app.buttons["look.camera.again"].firstMatch.tap()
        XCTAssertTrue(app.buttons["look.camera.shutter"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["look.camera.cancel"].firstMatch.tap()
        let cat = app.buttons["look.cat"].firstMatch
        XCTAssertTrue(app.waitFor(10) { cat.exists && cat.isHittable }, "cancelling did not go back to the looks")
        XCTAssertTrue(cat.isSelected, "the look changed although nobody kept the mug")
        XCTAssertFalse(app.buttons["look.mug"].exists, "a mug nobody kept is in the row")
        app.buttons["look.from-photo"].firstMatch.tap()
        shoot(app)
        XCTAssertTrue(keep.waitForExistence(timeout: 20), "the second photo asks again or did not come alive")
        keep.tap()
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(app.waitFor(10) { portrait.exists && portrait.isHittable }, "keeping it did not go back to the page")
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("the page wears the mug", app: app)
        portrait.tap()
        let mug = app.buttons["look.mug"].firstMatch
        XCTAssertTrue(mug.waitForExistence(timeout: 10) && mug.isSelected, "the mug is not the look now")
    }

    func testAPhotoWithAFaceIsNotSentAndSaysWhy() {
        let app = openCamera("looks-7-from-face")
        shoot(app)
        let again = app.buttons["look.camera.again"].firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 10), "a face is not stopped")
        XCTAssertFalse(app.buttons["look.ask.agree"].exists, "a photo with a face still asks to be sent")
        XCTAssertFalse(app.buttons["look.camera.keep"].exists)
        XCTAssertEqual(app.staticTexts["look.camera.words"].firstMatch.label, AppStrings.manage("lookFace"))
        attachScreenshot("a face stops it", app: app)
        again.tap()
        XCTAssertTrue(app.buttons["look.camera.shutter"].firstMatch.waitForExistence(timeout: 10))
    }

    func testSomeoneElsesCharacterIsRefusedWithAnotherIdea() {
        let app = openCamera("looks-8-refused", appearance: "dark")
        shoot(app)
        app.buttons["look.ask.agree"].firstMatch.tap()
        XCTAssertTrue(app.buttons["look.camera.again"].firstMatch.waitForExistence(timeout: 20), "the refusal is not shown")
        XCTAssertFalse(app.buttons["look.camera.keep"].exists)
        XCTAssertFalse(app.buttons["look.camera.retry"].exists, "the same photo can be sent again although it is refused")
        attachScreenshot("someone else's character is refused", app: app)
    }

    func testSomeoneNewCanStartWithAPhoto() {
        let app = DemoApp.launch("looks-9-first-from-photo", appearance: "dark")
        let take = app.buttons["look.from-photo"].firstMatch
        XCTAssertTrue(take.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("the first look page with the photo button", app: app)
        take.tap()
        shoot(app)
        app.buttons["look.ask.agree"].firstMatch.tap()
        let keep = app.buttons["look.camera.keep"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 20))
        keep.tap()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 10), "keeping the mug did not open the chat")
        XCTAssertTrue(app.waitFor(10) { app.composer.isHittable }, "the first look page is still in the way")
        XCTAssertFalse(take.exists)
    }

    func testALookYouMadeCanBeDeletedAndAReadyOneCannot() {
        let app = DemoApp.launch("looks-10-mine")
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(portrait.waitForExistence(timeout: 10))
        portrait.tap()
        let more = app.buttons["look.more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10), "a look you made cannot be deleted")
        more.tap()
        let delete = app.buttons[AppStrings.manage("lookDelete")].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 10))
        attachScreenshot("deleting a look you made", app: app)
        delete.tap()
        let mug = app.buttons["look.mug"].firstMatch
        XCTAssertTrue(mug.waitForNonExistence(timeout: 10), "the deleted look is still there")
        XCTAssertTrue(app.waitFor(10) { app.buttons["look.sunflower"].firstMatch.isSelected })
        XCTAssertFalse(more.exists, "a ready-made look can be deleted")
    }

    func testTheCameraPageFitsAtTheLargestTextSize() {
        let app = DemoApp.launch("looks-6-from-photo", textSize: DemoApp.largestText)
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(portrait.waitForExistence(timeout: 10))
        portrait.tap()
        let take = app.buttons["look.from-photo"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(take, in: app), "the photo button is out of reach at the largest text size")
        take.tap()
        shoot(app)
        let agree = app.buttons["look.ask.agree"].firstMatch
        XCTAssertTrue(agree.waitForExistence(timeout: 10) && agree.isHittable)
        attachScreenshot("asking at the largest text size", app: app)
        let question = app.staticTexts["look.camera.words"].firstMatch
        XCTAssertLessThan(question.frame.minY, agree.frame.minY - question.frame.height / 4, "the question is hidden behind the buttons at the largest text size")
        agree.tap()
        let keep = app.buttons["look.camera.keep"].firstMatch
        XCTAssertTrue(keep.waitForExistence(timeout: 20) && keep.isHittable, "the button is out of reach at the largest text size")
        attachScreenshot("the mug came alive at the largest text size", app: app)
    }
}
