import XCTest

@MainActor
final class StepOnYourMacTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testAStepOnYourMacSaysSoOnItsOwnLineWithNoPageAndAnOrdinaryStepDoesNot() {
        for textSize in [nil, DemoApp.largestText] {
            let name = textSize == nil ? "standard" : "largest"
            let booking = DemoApp.launch("next-22-chat-on-your-mac", textSize: textSize)
            let line = booking.descendants(matching: .any)["chat.process.inProgress"].firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 10), "没有正在做的那一行（\(name)）")
            let said = line.label.replacingOccurrences(of: "\u{2060}", with: "").replacingOccurrences(of: "\u{00A0}", with: " ")
            XCTAssertTrue(said.contains("登上你的 smart-ex 账号 · 在你 Mac 上"), "没写在你 Mac 上：\(line.label)")
            XCTAssertTrue(line.label.contains("1:12"), "没写多久了：\(line.label)")
            XCTAssertFalse(booking.descendants(matching: .any)["browser.live.preview"].firstMatch.exists, "在你 Mac 上做，聊天里却有画面卡片（\(name)）")
            XCTAssertFalse(booking.descendants(matching: .any)["browser.live.page"].firstMatch.exists, "在你 Mac 上做，画面自己铺满了（\(name)）")
            attachScreenshot("on your mac, \(name)", app: booking)
            booking.terminate()
            let ordinary = DemoApp.launch("next-22-chat-ordinary-step", textSize: textSize)
            let step = ordinary.descendants(matching: .any)["chat.process.inProgress"].firstMatch
            XCTAssertTrue(step.waitForExistence(timeout: 10), "没有正在做的那一行（\(name)）")
            XCTAssertTrue(step.label.contains("查周五早上的新干线"), "没写在做什么：\(step.label)")
            XCTAssertFalse(step.label.contains("Mac"), "不在 Mac 上做，却写了 Mac：\(step.label)")
            attachScreenshot("ordinary step, \(name)", app: ordinary)
            ordinary.terminate()
        }
        let writing = DemoApp.launch("16-chat-states-8-writing-file", textSize: DemoApp.largestText)
        XCTAssertTrue(writing.descendants(matching: .any)["chat.file.writing"].firstMatch.waitForExistence(timeout: 10), "没有写文件的卡片")
        attachScreenshot("writing a file, largest", app: writing)
    }
}
