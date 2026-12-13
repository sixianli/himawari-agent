import UIKit
import XCTest

@MainActor
final class ChatInputProbeTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testProbe01Baseline() {
        let app = DemoApp.launch("04-chat")
        typable(app, "baseline")
    }

    func testProbe02MenuDismissed() {
        let app = DemoApp.launch("04-chat")
        let answer = answerText(app)
        let copy = app.buttons[SourceText.zh(module, "chat.menu.copy")].firstMatch
        _ = DemoApp.longPress(answer, for: 1.5, until: copy)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
        Thread.sleep(forTimeInterval: 1)
        typable(app, "menu-dismissed")
    }

    func testProbe03SelectThenTapElsewhere() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.select", in: app)
        _ = app.textViews["chat.selectInPlace"].firstMatch.waitForExistence(timeout: 5)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        Thread.sleep(forTimeInterval: 1)
        typable(app, "select-then-elsewhere")
    }

    func testProbe04SelectThenTapInput() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.select", in: app)
        _ = app.textViews["chat.selectInPlace"].firstMatch.waitForExistence(timeout: 5)
        Thread.sleep(forTimeInterval: 1)
        typable(app, "select-then-input")
    }

    func testProbe05CopyThenInput() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.copy", in: app)
        Thread.sleep(forTimeInterval: 2)
        typable(app, "copy-then-input")
    }

    func testProbe06ReplyThenDismissThenCancel() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.reply", in: app)
        Thread.sleep(forTimeInterval: 1)
        report("reply-keyboard-up", app.keyboards.firstMatch.exists, app)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        Thread.sleep(forTimeInterval: 1)
        let cancel = app.buttons[SourceText.zh(module, "chat.reply.cancel")].firstMatch
        if cancel.exists { cancel.tap() }
        Thread.sleep(forTimeInterval: 1)
        typable(app, "reply-dismiss-cancel")
    }

    func testProbe07TypeSendThenInputAgain() {
        let app = DemoApp.launch("04-chat")
        guard typable(app, "first") else { return }
        input(app).typeText("几点")
        let send = app.buttons["chat.send"].firstMatch
        if send.waitForExistence(timeout: 5) { send.tap() }
        Thread.sleep(forTimeInterval: 3)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        Thread.sleep(forTimeInterval: 1)
        typable(app, "after-send")
    }

    func testProbe08KeyboardSwipedAway() {
        let app = DemoApp.launch("motion-scroll-under-glass")
        guard typable(app, "first") else { return }
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
        from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        Thread.sleep(forTimeInterval: 1.5)
        report("keyboard-gone-after-swipe", !app.keyboards.firstMatch.exists, app)
        typable(app, "after-swipe-dismiss")
    }

    func testProbe09KeyboardTapAway() {
        let app = DemoApp.launch("04-chat")
        guard typable(app, "first") else { return }
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        Thread.sleep(forTimeInterval: 1.5)
        report("keyboard-gone-after-tap", !app.keyboards.firstMatch.exists, app)
        typable(app, "after-tap-dismiss")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        Thread.sleep(forTimeInterval: 1.5)
        typable(app, "after-tap-dismiss-2")
    }

    func testProbe10BackgroundAndBack() {
        let app = DemoApp.launch("04-chat")
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        app.activate()
        Thread.sleep(forTimeInterval: 2)
        typable(app, "background-back")
    }

    func testProbe11KeyboardUpBackgroundAndBack() {
        let app = DemoApp.launch("04-chat")
        guard typable(app, "first") else { return }
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 2)
        app.activate()
        Thread.sleep(forTimeInterval: 2)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        Thread.sleep(forTimeInterval: 1)
        typable(app, "keyboard-background-back")
    }

    func testProbe12ScrollUpAndJump() {
        let app = DemoApp.launch("motion-scroll-under-glass")
        let jump = app.buttons["chat.jumpLatest"].firstMatch
        if !jump.waitForExistence(timeout: 12) {
            for _ in 0..<4 where !jump.exists { app.swipeDown() }
        }
        typable(app, "scrolled-up")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        Thread.sleep(forTimeInterval: 1)
        if jump.exists { jump.tap() }
        Thread.sleep(forTimeInterval: 2)
        typable(app, "after-jump")
    }

    func testProbe13HeldBarCountsDown() {
        let app = DemoApp.launch("next-16-chat-held")
        Thread.sleep(forTimeInterval: 2)
        typable(app, "held-bar")
    }

    func testProbe14SelectThenCopyFromEditMenuThenInput() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.select", in: app)
        let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
        if copy.waitForExistence(timeout: 5) { copy.tap() }
        Thread.sleep(forTimeInterval: 1)
        typable(app, "select-copy-input")
    }

    func testProbe15LongPressWordSelects() {
        let app = DemoApp.launch("04-chat")
        let answer = answerText(app)
        let frame = answer.frame
        print("PROBE answer-frame=\(frame)")
        let item = app.buttons[SourceText.zh(module, "chat.menu.select")].firstMatch
        let offsets: [CGVector] = [CGVector(dx: 30, dy: 14), CGVector(dx: frame.width * 0.5, dy: frame.height * 0.5), CGVector(dx: frame.width * 0.3, dy: frame.height - 14)]
        for (index, offset) in offsets.enumerated() {
            let relaunched = index == 0 ? app : DemoApp.launch("04-chat")
            let target = answerText(relaunched)
            let point = target.coordinate(withNormalizedOffset: .zero).withOffset(offset)
            attachScreenshot("probe15-before-\(index)", app: relaunched)
            guard DemoApp.longPress(at: point, for: 1.5, until: relaunched.buttons[SourceText.zh(module, "chat.menu.select")].firstMatch) else {
                print("PROBE select-word index=\(index) no-menu")
                continue
            }
            relaunched.buttons[SourceText.zh(module, "chat.menu.select")].firstMatch.tap()
            Thread.sleep(forTimeInterval: 1.5)
            attachScreenshot("probe15-selected-\(index)-at-\(Int(offset.dx))x\(Int(offset.dy))", app: relaunched)
            let copy = relaunched.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
            if copy.waitForExistence(timeout: 5) { copy.tap() }
            Thread.sleep(forTimeInterval: 0.5)
            relaunched.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
            Thread.sleep(forTimeInterval: 0.5)
            let field = input(relaunched)
            let paste = relaunched.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["粘贴", "Paste"])).firstMatch
            _ = DemoApp.longPress(field, for: 1.2, until: paste)
            if paste.exists { paste.tap() }
            Thread.sleep(forTimeInterval: 0.5)
            print("PROBE select-word index=\(index) offset=\(offset) copied=\((field.value as? String) ?? "nil")")
        }
        _ = item
    }

    func testProbe16TapTheBarAroundTheText() {
        let app = DemoApp.launch("04-chat")
        let field = input(app)
        let frame = field.frame
        print("PROBE input-frame=\(frame) window=\(app.windows.firstMatch.frame)")
        let spots: [(String, CGVector)] = [
            ("center", CGVector(dx: frame.midX, dy: frame.midY)),
            ("above-text", CGVector(dx: frame.midX, dy: frame.minY - 5)),
            ("below-text", CGVector(dx: frame.midX, dy: frame.maxY + 5)),
            ("left-of-text", CGVector(dx: frame.minX - 6, dy: frame.midY)),
            ("right-end-of-text", CGVector(dx: frame.maxX - 4, dy: frame.midY)),
        ]
        let origin = app.coordinate(withNormalizedOffset: .zero)
        for (name, spot) in spots {
            origin.withOffset(spot).tap()
            let ok = DemoApp.waitUntil(timeout: 3) {
                app.keyboards.firstMatch.exists && ((field.value(forKey: "hasKeyboardFocus") as? Bool) ?? false)
            }
            print("PROBE bar-tap \(name) at=\(spot) keyboard=\(ok ? "ok" : "FAILED")")
            attachScreenshot("probe16-\(name)", app: app)
            if ok {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
                _ = DemoApp.waitUntil(timeout: 3) { !app.keyboards.firstMatch.exists }
            }
        }
    }

    @discardableResult
    private func typable(_ app: XCUIApplication, _ step: String) -> Bool {
        let field = input(app)
        let frameBefore = field.frame
        field.tap()
        let ok = DemoApp.waitUntil(timeout: 5) {
            app.keyboards.firstMatch.exists && ((field.value(forKey: "hasKeyboardFocus") as? Bool) ?? false)
        }
        report("typable-\(step)", ok, app)
        if !ok {
            print("PROBE detail step=\(step) field=\(frameBefore) hittable=\(field.isHittable) keyboard=\(app.keyboards.firstMatch.exists) focus=\(String(describing: field.value(forKey: "hasKeyboardFocus")))")
            print(app.debugDescription)
        }
        return ok
    }

    private func report(_ step: String, _ ok: Bool, _ app: XCUIApplication) {
        print("PROBE \(step)=\(ok ? "ok" : "FAILED")")
        attachScreenshot("probe-\(step)", app: app)
        XCTAssertTrue(ok, "probe \(step) failed")
    }

    private func input(_ app: XCUIApplication) -> XCUIElement {
        let field = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat input is not on screen")
        return field
    }

    private func answerText(_ app: XCUIApplication) -> XCUIElement {
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer is not on screen")
        _ = DemoApp.waitUntil(timeout: 5) { answer.isHittable }
        return answer
    }

    private func choose(_ key: String, in app: XCUIApplication) {
        let answer = answerText(app)
        let item = app.buttons[SourceText.zh(module, key)].firstMatch
        XCTAssertTrue(DemoApp.longPress(answer, for: 1.5, until: item), "no \(key)")
        item.tap()
    }
}
