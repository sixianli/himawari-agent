import UIKit
import XCTest

extension AccessibilityAuditTests {
    private func growth(from standard: (CGFloat, CGFloat), to largest: (CGFloat, CGFloat)) -> TextGrowth {
        TextGrowth(standard: CGSize(width: standard.0, height: standard.1), largest: CGSize(width: largest.0, height: largest.1))
    }

    private func box(at place: (CGFloat, CGFloat), _ size: (CGFloat, CGFloat)) -> CGRect {
        CGRect(x: place.0, y: place.1, width: size.0, height: size.1)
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

    func testWordsInASystemBarGrowAsFarAsTheBarLetsThem() {
        let range = growth(from: (30.3, 20.3), to: (36.3, 25.3))
        XCTAssertFalse(range.lettersGrew, "a system bar stops growing its words early, so the usual measure cannot judge them")
        XCTAssertTrue(range.grewAsFarAsASystemBarLets, "the range at the top of the developer page did grow (run 51637163219)")
        XCTAssertFalse(growth(from: (30, 20), to: (30, 20)).grewAsFarAsASystemBarLets, "words that never grow passed because they sit in a bar")
        XCTAssertFalse(growth(from: (30, 20), to: (30, 40)).grewAsFarAsASystemBarLets, "a taller box around the same words passed for grown words")
        XCTAssertFalse(growth(from: (0, 0), to: (36, 25)).grewAsFarAsASystemBarLets)
    }

    func testTheLettersOnAButtonAreMeasuredWhenItsPaddingHidesTheirGrowth() {
        XCTAssertFalse(growth(from: (370, 64), to: (370, 81)).lettersGrew, "the frame alone proves nothing (run 51637163219, the button that opens LINE)")
        XCTAssertTrue(LetterGrowth(standard: 15, largest: 45).grew)
        XCTAssertFalse(LetterGrowth(standard: 15, largest: 15).grew, "letters that kept their size passed for grown ones")
        XCTAssertFalse(LetterGrowth(standard: 0, largest: 45).grew, "letters that were never measured passed for grown ones")
        XCTAssertFalse(LetterGrowth(standard: 15, largest: 18).grew)
        XCTAssertTrue(LetterGrowth(standard: 15, largest: 18).grewAsFarAsASystemBarLets)
        XCTAssertFalse(LetterGrowth(standard: 15, largest: 15).grewAsFarAsASystemBarLets)
    }

    func testAButtonFilledByAPictureHasNoWordsToGrow() {
        func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
            CGRect(origin: CGPoint(x: x, y: y), size: CGSize(width: width, height: height))
        }
        let photo = box(72.3, 193.3, 74, 74)
        XCTAssertTrue(Self.picture(box(60, 193.3, 98.7, 74), fills: photo), "a sent photo was taken for words that have to grow (run 51637163219, next-18-chat-attachments-10)")
        XCTAssertFalse(Self.picture(box(80, 200, 19, 19), fills: photo), "an icon beside words excused the words from growing")
        XCTAssertTrue(Self.picture(box(342, 72, 44, 44), fills: box(326, 56, 76, 76)), "a button that is only an icon was taken for words (run 52519343839, next-23-jobs-waiting)")
    }

    func testARowThatOnlyWrapsItsWordsIsJudgedByTheWords() {
        func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
            CGRect(origin: CGPoint(x: x, y: y), size: CGSize(width: width, height: height))
        }
        let row = box(16, 368, 370, 52)
        let words = box(32, 384, 67, 20)
        XCTAssertEqual(Self.wordsFrame(in: row, words: words), words, "the row around the words was measured instead of the words (run 51669545880, next-20-mailbox-stranger)")
        XCTAssertEqual(Self.wordsFrame(in: row, words: box(32, 600, 67, 20)), row, "the same words elsewhere on the page stood in for this row")
        XCTAssertEqual(Self.wordsFrame(in: row, words: nil), row)
    }

    func testALabelThatNamesAFileOrSiteInWordsIsReadAloudAsIs() {
        for label in ["报价单.pdf", "版本、1.0.0", "pypi.org、只看和下载", "把“想读的书.xlsx”放进能上网的电脑？"] {
            XCTAssertTrue(Self.saysAWord(label), "\(label) says what it is, yet counts as unreadable (nightly audit of 12-29)")
        }
        for label in ["expenses.md", "claude.ai", "public/icon.png", "TOOL_REJECTED_BEFORE_RUN", "closeButtonIcon", "https://fruit.example/order", ""] {
            XCTAssertFalse(Self.saysAWord(label), "\(label) is only code, yet passes for words")
        }
    }

    func testWordsCountAsWholeOnlyWhenAsMuchIsDrawnAndNothingIsCutShort() {
        let standard = DrawnWords(tallest: 11, length: 219, ellipses: 0)
        XCTAssertTrue(WordGrowth(standard: standard, largest: DrawnWords(tallest: 38.7, length: 760, ellipses: 0)).showsEveryWord)
        XCTAssertFalse(WordGrowth(standard: standard, largest: DrawnWords(tallest: 38.7, length: 693, ellipses: 1)).showsEveryWord, "words that end in … passed (project page footer, nightly audit of 12-29)")
        XCTAssertFalse(WordGrowth(standard: standard, largest: DrawnWords(tallest: 38.7, length: 400, ellipses: 0)).showsEveryWord, "half of the words passed for all of them")
        XCTAssertFalse(WordGrowth(standard: standard, largest: DrawnWords(tallest: 11, length: 219, ellipses: 0)).showsEveryWord, "words that did not grow passed")
        XCTAssertTrue(WordGrowth(standard: DrawnWords(tallest: 11, length: 219, ellipses: 1), largest: DrawnWords(tallest: 38.7, length: 760, ellipses: 1)).showsEveryWord, "words written with … were taken for cut")
    }

    func testALineSeenEndingInDotsBothWaysIsProvenCut() {
        func growth(_ before: DrawnWords, _ after: DrawnWords) -> WordGrowth { WordGrowth(standard: before, largest: after) }
        let line = growth(DrawnWords(tallest: 11.3, length: 289.7, ellipses: 0), DrawnWords(tallest: 37.3, length: 473, ellipses: 1))
        let row = growth(DrawnWords(tallest: 11.7, length: 264.3, ellipses: 0), DrawnWords(tallest: 36.7, length: 177.3, ellipses: 1))
        let whole = growth(DrawnWords(tallest: 11.7, length: 264.3, ellipses: 0), DrawnWords(tallest: 36.7, length: 870, ellipses: 0))
        XCTAssertTrue(WordGrowth.proveACut([line, row]), "the line under the chat deletion sheet ended in … and passed (run 53226534213)")
        XCTAssertFalse(WordGrowth.proveACut([line, whole]), "dots seen only one way may be part of the words around it")
        XCTAssertFalse(WordGrowth.proveACut([line, nil]), "what could not be measured proves nothing")
        XCTAssertFalse(WordGrowth.proveACut([]), "measuring nothing proves nothing")
    }

    func testWordsInASystemBarGrowOnlyAsFarAsTheBarLetsThem() {
        let growth = WordGrowth(standard: DrawnWords(tallest: 14.3, length: 23.7, ellipses: 0), largest: DrawnWords(tallest: 17.3, length: 28.7, ellipses: 0))
        XCTAssertTrue(growth.showsEveryWord(inSystemBar: true), "the bar's own limit was taken for cut words (run 52519343839)")
        XCTAssertFalse(growth.showsEveryWord(inSystemBar: false), "words on the page passed without growing")
        XCTAssertFalse(WordGrowth(standard: growth.standard, largest: DrawnWords(tallest: 17.3, length: 26, ellipses: 1)).showsEveryWord(inSystemBar: true), "words cut short in a bar passed")
    }

    func testOfTwoButtonsWithTheSameNameTheOneFartherFromTheEdgeIsMeasured() {
        func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
            CGRect(origin: CGPoint(x: x, y: y), size: CGSize(width: width, height: height))
        }
        let window = box(0, 0, 402, 874)
        let whole = box(331.5, 264.3, 44, 44)
        let covered = box(331.5, 775.9, 44, 44)
        XCTAssertEqual(Self.wholest(whole, covered, in: window), whole, "the copy button half under the input box was measured (nightly audit of 12-29, next-5-chat-json)")
        XCTAssertEqual(Self.wholest(covered, whole, in: window), whole)
        XCTAssertEqual(Self.wholest(nil, covered, in: window), covered)
    }

    func testOnlyTheSystemsOwnControlsMayDrawTheirWordsTheirWay() {
        XCTAssertTrue(Self.isDrawnBySystem(.menuItem))
        XCTAssertTrue(Self.isDrawnBySystem(.segmentedControl), "the system draws a segmented control at one size (run 52519343839)")
        XCTAssertFalse(Self.isDrawnBySystem(.button))
        XCTAssertFalse(Self.isDrawnBySystem(.staticText))
    }

    func testOnlyWordsHaveToGrow() {
        XCTAssertFalse(Self.saysSomething("·"), "a separator was taken for text that has to grow (run 51481270127, next-8-background)")
        XCTAssertTrue(Self.saysSomething("· 等 2 件"))
        XCTAssertTrue(Self.saysSomething("5.1%"))
    }

    func testAPageTitleIsNotMeasuredInPlaceOfTheButtonWithTheSameName() {
        let button = ElementIdentity(type: .button, name: "删除账号")
        let row = box(at: (16, 467), (370, 52))
        let title = box(at: (165, 76), (72, 21))
        let ownWords = box(at: (36, 482), (68, 22))
        XCTAssertFalse(Self.isTheOnlyOneNamed(button, at: row, among: [(.staticText, title), (.button, row)]), "the title was found first, so nobody scrolled down to the button (run 53239850333)")
        XCTAssertTrue(Self.isTheOnlyOneNamed(button, at: row, among: [(.button, row), (.staticText, ownWords)]), "the words inside the button are the button's own")
    }

    func testOnlyTheTitleAndBackButtonOfASystemBarMayKeepTheirSize() {
        let bar = "模型 第 1 次"
        XCTAssertTrue(Self.isDrawnBySystemBar(.staticText, label: bar, identifier: "", barTitle: bar), "the system draws this title at one size (run 51481270127, the developer page of one model call)")
        XCTAssertTrue(Self.isDrawnBySystemBar(.button, label: "开发者", identifier: "BackButton", barTitle: bar))
        XCTAssertFalse(Self.isDrawnBySystemBar(.staticText, label: "花了不到 0.01 美元", identifier: "", barTitle: bar), "our own words in a bar must still grow")
        XCTAssertFalse(Self.isDrawnBySystemBar(.button, label: "完成", identifier: "", barTitle: bar), "our own button in a bar must still grow")
        XCTAssertFalse(Self.isDrawnBySystemBar(.staticText, label: "", identifier: "", barTitle: ""), "a bar without a title proves nothing")
    }

    func testWordsAreOnlyTrustedWhenTheySpellTheWholeName() {
        let button = box(at: (295, 467), (76, 99))
        let name = SeenWords.Word(text: "白 狐狸", frame: box(at: (312, 546), (42, 16)))
        let neighbour = SeenWords.Word(text: "小猫", frame: box(at: (212, 546), (28, 16)))
        XCTAssertEqual(SeenWords.lines(spelling: "白狐狸", in: button, among: [neighbour, name]), [box(at: (310, 544), (46, 20))])
        XCTAssertNil(SeenWords.lines(spelling: "白狐狸，正在用", in: button, among: [name]), "words too pale to be read must keep the button failing")
        XCTAssertNil(SeenWords.lines(spelling: "白狐狸", in: button, among: [neighbour]), "a name nobody can see must keep the button failing")
        XCTAssertNil(SeenWords.lines(spelling: "", in: button, among: []), "a button without a name proves nothing")
    }

    func testOnlyWordsOutsideTheStatusBarAndWithoutANameCountAsUnread() {
        let bar = box(at: (0, 0), (402, 54))
        let clock = SeenWords.Word(text: "4:11", frame: box(at: (63, 24), (33, 15)))
        let shop = SeenWords.Word(text: "鮨みなと", frame: box(at: (90, 560), (80, 20)))
        let row = box(at: (80, 550), (200, 60))
        XCTAssertTrue(SeenWords(words: [clock, shop], named: [row], statusBar: bar).everyWordIsReadAloud, "the system's own clock was taken for words of ours that nobody reads aloud (run 53156839685, next-23-phone-lock-screen)")
        XCTAssertEqual(SeenWords(words: [clock, shop], named: [], statusBar: bar).unread.map(\.text), ["鮨みなと"], "words of ours without a name must be reported")
        XCTAssertFalse(SeenWords(words: [clock], named: [], statusBar: .null).everyWordIsReadAloud, "without knowing where the status bar is, nothing is forgiven")
        XCTAssertFalse(SeenWords(words: [], named: [row], statusBar: bar).everyWordIsReadAloud, "seeing no words at all proves nothing")
    }
}
