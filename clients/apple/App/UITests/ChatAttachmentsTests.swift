import XCTest

@MainActor
final class ChatAttachmentsTests: XCTestCase {
    private let module = "HimawariChat"
    private let bubbleShareOfTheScreen: CGFloat = 0.78
    private let roundingSlack: CGFloat = 1

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTwoAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble() {
        let app = DemoApp.launch("next-18-chat-attachments-2")
        let tiles = sentTiles(expected: 2, in: app)
        assertInsideTheScreenAsEqualTiles(tiles, in: app)
    }

    func testTheWordsOnAPlaceTileSitWhereTheyAreDrawnNotOverItsWholeMap() {
        let app = DemoApp.launch("next-18-chat-attachments-2")
        let tile = sentTiles(expected: 2, in: app)[0].frame
        let words = app.staticTexts[SourceText.zh(module, "place.title")].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "the place tile does not say what it is")
        XCTAssertLessThan(words.frame.height, tile.height / 2, "the words on the place tile claim \(words.frame), as much as the map in \(tile)")
        XCTAssertTrue(app.buttons.matching(identifier: "chat.attachment.tile").firstMatch.isHittable, "the place tile cannot be tapped")
    }

    func testFourAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble() {
        let app = DemoApp.launch("next-18-chat-attachments-4")
        let tiles = sentTiles(expected: 4, in: app)
        assertInsideTheScreenAsEqualTiles(tiles, in: app)
    }

    func testTenAttachmentsAreEqualTilesInsideTheScreenAndNoWiderThanABubble() {
        let app = DemoApp.launch("next-18-chat-attachments-10")
        let tiles = sentTiles(expected: 10, in: app)
        assertInsideTheScreenAsEqualTiles(tiles, in: app)
    }

    func testAtTheLargestTextSizeThePlaceAndTheFileEachTakeAWholeRowSoTheirWordsFit() {
        let normal = sentTiles(expected: 4, in: DemoApp.launch("next-18-chat-attachments-4")).map(\.frame)
        let app = DemoApp.launch("next-18-chat-attachments-4", textSize: DemoApp.largestText)
        let frames = sentTiles(expected: 4, in: app).map(\.frame)
        attachScreenshot("attachments-largest-text", app: app)
        let screen = app.windows.firstMatch.frame
        for (name, row) in [("place", frames[2]), ("file", frames[3])] {
            XCTAssertGreaterThanOrEqual(row.width, screen.width * 0.7, "the \(name) is squeezed into \(row.width) points at the largest text size")
            XCTAssertGreaterThan(row.height, normal[0].height, "the \(name) did not grow with its words")
            XCTAssertGreaterThanOrEqual(row.minX, screen.minX - roundingSlack, "the \(name) runs off the left of the screen")
            XCTAssertLessThanOrEqual(row.maxX, screen.maxX + roundingSlack, "the \(name) runs off the right of the screen")
        }
        XCTAssertGreaterThanOrEqual(frames[3].minY, frames[2].maxY, "the file is not on a row of its own below the place")
        XCTAssertEqual(frames[0].width, normal[0].width, accuracy: roundingSlack, "the photos changed size although they carry no words")
    }

    func testAtTheLargestTextSizeScrollingToTheTopBringsEveryAttachmentOutFromUnderHimawari() {
        let app = DemoApp.launch("next-18-chat-attachments-4", textSize: DemoApp.largestText)
        let tiles = sentTiles(expected: 4, in: app)
        let puck = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar.")).firstMatch
        XCTAssertTrue(puck.waitForExistence(timeout: 10), "Himawari is not at the top of the chat")
        XCTAssertLessThan(tiles[0].frame.minY, puck.frame.maxY, "the message fits on the screen at the largest text size, so this check cannot tell whether scrolling uncovers it")
        let start = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        for _ in 0..<3 {
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 350)))
            Thread.sleep(forTimeInterval: 1.5)
        }
        attachScreenshot("attachments-largest-text-scrolled-to-the-top", app: app)
        let bottomOfHimawari = puck.frame.maxY
        let covered = tiles.map(\.frame).filter { $0.minY < bottomOfHimawari }
        XCTAssertEqual(covered, [], "Himawari still covers these attachments after scrolling to the top, the circle ends at \(bottomOfHimawari)")
    }

    func testTappingTheSecondTileOpensEveryAttachmentFullScreenSwipingReachesTheLastAndTheFileOpens() {
        let app = DemoApp.launch("next-18-chat-attachments-4")
        let tiles = sentTiles(expected: 4, in: app)
        let counter = app.staticTexts["chat.attachment.counter"].firstMatch
        XCTAssertTrue(DemoApp.tap(tiles[1], until: counter), "tapping the second attachment did not open the full-screen viewer")
        XCTAssertEqual(counter.label, "2 / 4", "the viewer did not open on the attachment that was tapped")
        app.swipeLeft()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { counter.label == "3 / 4" }, "swiping left did not go to the next attachment, the title reads \(counter.label)")
        app.swipeLeft()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { counter.label == "4 / 4" }, "swiping left again did not reach the last attachment, the title reads \(counter.label)")
        let open = app.buttons["chat.attachment.open"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 5), "the sent file's page has no \(SourceText.zh(module, "chat.file.open")) button")
        open.tap()
        let content = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "先读项目说明", "先读项目说明")).firstMatch
        XCTAssertTrue(content.waitForExistence(timeout: 10), "opening the sent file did not show what is in it")
        app.buttons[SourceText.zh("HimawariDesign", "fileViewer.close")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !content.exists }, "the file viewer did not close")
        let close = app.navigationBars.buttons[SourceText.zh(module, "common.ok")].firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 5), "the full-screen viewer has no close button")
        close.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !counter.exists }, "the close button did not close the full-screen viewer")
    }

    func testAMessageWithoutAttachmentsShowsNoTiles() {
        let app = DemoApp.launch("04-chat")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch.waitForExistence(timeout: 10), "the chat did not show its answer")
        XCTAssertEqual(app.buttons.matching(identifier: "chat.attachment.tile").count, 0, "a chat whose messages carry no attachments shows attachment tiles")
    }

    private func sentTiles(expected count: Int, in app: XCUIApplication) -> [XCUIElement] {
        let query = app.buttons.matching(identifier: "chat.attachment.tile")
        XCTAssertTrue(query.firstMatch.waitForExistence(timeout: 10), "the message shows no attachment tiles")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { query.count == count }, "the message shows \(query.count) attachment tiles, expected \(count)")
        return query.allElementsBoundByIndex
    }

    private func assertInsideTheScreenAsEqualTiles(_ tiles: [XCUIElement], in app: XCUIApplication) {
        let screen = app.windows.firstMatch.frame
        let frames = tiles.map(\.frame)
        let outside = frames.filter { $0.minX < screen.minX - roundingSlack || $0.maxX > screen.maxX + roundingSlack }
        XCTAssertEqual(outside, [], "these attachment tiles run off the \(screen.width)-point screen")
        let groupWidth = (frames.map(\.maxX).max() ?? 0) - (frames.map(\.minX).min() ?? 0)
        XCTAssertLessThanOrEqual(groupWidth, screen.width * bubbleShareOfTheScreen + roundingSlack, "the attachments together are wider than a bubble")
        let first = frames[0].size
        let unequal = frames.filter { abs($0.width - first.width) > roundingSlack || abs($0.height - first.height) > roundingSlack }
        XCTAssertEqual(unequal, [], "the attachment tiles are not all the size of the first one, \(first)")
        XCTAssertEqual(first.width, first.height, accuracy: roundingSlack, "the attachment tiles are not square")
    }
}
