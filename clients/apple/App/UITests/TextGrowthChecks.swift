import UIKit
import XCTest

extension AccessibilityAuditTests {
    private func growth(from standard: (CGFloat, CGFloat), to largest: (CGFloat, CGFloat)) -> TextGrowth {
        TextGrowth(standard: CGSize(width: standard.0, height: standard.1), largest: CGSize(width: largest.0, height: largest.1))
    }

    func testTextThatGrewButLostItsWordsIsNotTakenForReadable() {
        let taskName = growth(from: (139, 17), to: (30, 47))
        XCTAssertTrue(taskName.lettersGrew, "the letters did grow, only the words are gone")
        XCTAssertFalse(taskName.showsEveryWord, "a task name cut down to an ellipsis passed for readable text (run 51191279817, next-8-background)")
        let place = growth(from: (48, 18), to: (62, 52))
        XCTAssertFalse(place.showsEveryWord, "a tile caption cut down to an ellipsis passed for readable text (run 51191279817, next-18-chat-attachments-2)")
        let threeLines = growth(from: (300, 67), to: (300, 188))
        XCTAssertFalse(threeLines.showsEveryWord, "a paragraph held to three lines passed for readable text")
        let twoLines = growth(from: (300, 20), to: (300, 125))
        XCTAssertFalse(twoLines.showsEveryWord, "a full line of text held to two lines passed for readable text")
    }

    func testTextThatGrewAndWrapsKeepsEveryWord() {
        for (name, size) in [
            ("a date on one line", growth(from: (85, 14), to: (283, 51))),
            ("a short message over four lines", growth(from: (190, 42), to: (200, 328))),
            ("a status over two lines", growth(from: (56, 20), to: (126, 125))),
            ("a label inside a 44 point row", growth(from: (42, 43), to: (130, 52))),
        ] {
            XCTAssertTrue(size.showsEveryWord, "\(name) is fully shown but was taken for cut-off text")
        }
    }

    func testTextThatStaysTheSameSizeHasNotGrown() {
        let fixed = growth(from: (73, 73), to: (73, 73))
        XCTAssertFalse(fixed.lettersGrew)
        XCTAssertFalse(fixed.showsEveryWord)
        XCTAssertFalse(growth(from: (0, 0), to: (40, 40)).lettersGrew, "text that was not on screen at the standard size proves nothing")
    }

    func testOnlyWordsHaveToGrow() {
        XCTAssertFalse(Self.saysSomething("·"), "a separator was taken for text that has to grow (run 51481270127, next-8-background)")
        XCTAssertTrue(Self.saysSomething("· 等 2 件"))
        XCTAssertTrue(Self.saysSomething("5.1%"))
    }

    func testOnlyTheTitleAndBackButtonOfASystemBarMayKeepTheirSize() {
        let bar = "模型 第 1 次"
        XCTAssertTrue(Self.isDrawnBySystemBar(.staticText, label: bar, identifier: "", barTitle: bar), "the system draws this title at one size (run 51481270127, the developer page of one model call)")
        XCTAssertTrue(Self.isDrawnBySystemBar(.button, label: "开发者", identifier: "BackButton", barTitle: bar))
        XCTAssertFalse(Self.isDrawnBySystemBar(.staticText, label: "花了不到 0.01 美元", identifier: "", barTitle: bar), "our own words in a bar must still grow")
        XCTAssertFalse(Self.isDrawnBySystemBar(.button, label: "完成", identifier: "", barTitle: bar), "our own button in a bar must still grow")
        XCTAssertFalse(Self.isDrawnBySystemBar(.staticText, label: "", identifier: "", barTitle: ""), "a bar without a title proves nothing")
    }
}
