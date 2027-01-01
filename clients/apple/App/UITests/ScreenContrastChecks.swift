import UIKit
import XCTest

extension AccessibilityAuditTests {
    private static let passing = 4.5
    private var page: CGRect { Self.box(0, 0, 300, 60) }
    private var white: CGFloat { 255 }
    private var black: CGFloat { 0 }

    private static func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
        CGRect(origin: CGPoint(x: x, y: y), size: CGSize(width: width, height: height))
    }

    private func rgb(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat) -> CGColor {
        CGColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1)
    }

    private func gray(_ value: CGFloat) -> CGColor { rgb(value, value, value) }

    private func fill(_ context: CGContext, _ value: CGFloat, _ frame: CGRect) {
        context.setFillColor(gray(value))
        context.fill(frame)
    }

    private func write(_ text: String, _ color: CGColor, at x: CGFloat, points: CGFloat = 15) {
        let attributes: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: points), .foregroundColor: UIColor(cgColor: color)]
        NSAttributedString(string: text, attributes: attributes).draw(at: CGPoint(x: x, y: 20))
    }

    private func weakest(on background: CGFloat, ignoringEdges: Bool = false, _ draw: (CGContext) -> Void) throws -> Double? {
        try pixels(on: background, draw).weakestMark(in: page, ignoringEdges: ignoringEdges)
    }

    private func pixels(on background: CGFloat, _ draw: (CGContext) -> Void) throws -> ScreenPixels {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = true
        format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(size: page.size, format: format).image { context in
            fill(context.cgContext, background, page)
            draw(context.cgContext)
        }
        let picture = try XCTUnwrap(image.cgImage)
        return try XCTUnwrap(ScreenPixels(picture, pointWidth: page.width))
    }

    func testReadableTextPassesAndPaleTextDoesNot() throws {
        let readable = try weakest(on: white) { _ in write("− 看改动 42", gray(90), at: 20) }
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(readable), Self.passing)
        let pale = try weakest(on: white) { _ in write("− 看改动 42", gray(150), at: 20) }
        XCTAssertLessThan(try XCTUnwrap(pale), Self.passing)
    }

    func testRedOnAGreyCapsuleFails() throws {
        let ratio = try weakest(on: 86) { _ in write("−10 行（会整份删掉）", rgb(255, 105, 97), at: 20) }
        XCTAssertLessThan(try XCTUnwrap(ratio), Self.passing)
    }

    func testOneReadableWordDoesNotHideAPaleOneBesideIt() throws {
        let ratio = try weakest(on: white) { _ in
            write("清楚的字", gray(black), at: 20)
            write("看不清的字", gray(160), at: 150)
        }
        XCTAssertLessThan(try XCTUnwrap(ratio), Self.passing)
    }

    func testADarkBarInTheSameFrameDoesNotHidePaleText() throws {
        let ratio = try weakest(on: white) { context in
            write("撤回这个文件", gray(170), at: 20)
            fill(context, black, Self.box(100, 52, 100, 5))
        }
        XCTAssertLessThan(try XCTUnwrap(ratio), Self.passing)
    }

    func testAPalePictureAboveANameIsNotTakenForPaleLetters() throws {
        let name = Self.box(150, 16, 80, 26)
        for (ink, readable) in [(CGFloat(90), true), (CGFloat(160), false)] {
            let drawn = try pixels(on: white) { context in
                fill(context, 225, Self.box(20, 10, 9, 30))
                fill(context, 225, Self.box(20, 10, 40, 6))
                write("白狐狸", gray(ink), at: 160)
            }
            let whole = try XCTUnwrap(drawn.weakestMark(in: page, ignoringEdges: true))
            XCTAssertLessThan(whole, Self.passing, "the pale fur no longer spoils the whole button, so this check proves nothing")
            XCTAssertEqual(try XCTUnwrap(drawn.weakestMark(inEveryOneOf: [name])) >= Self.passing, readable)
            XCTAssertNil(drawn.weakestMark(inEveryOneOf: [name, Self.box(260, 16, 30, 26)]), "a line with nothing drawn in it proves nothing")
        }
    }

    func testHighlightedWordsAreMeasuredAgainstTheirHighlight() throws {
        for (ink, readable) in [(black, true), (CGFloat(110), false)] {
            let ratio = try weakest(on: white) { context in
                write("名字是", gray(black), at: 20)
                fill(context, 200, Self.box(120, 18, 60, 22))
                write("向日葵", gray(ink), at: 126)
            }
            XCTAssertEqual(try XCTUnwrap(ratio) >= Self.passing, readable)
        }
    }

    func testTheTallestLetterIsMeasuredWhateverTheSizeOfTheButtonAroundIt() throws {
        func tallest(_ points: CGFloat, button: CGRect) throws -> CGFloat {
            let drawn = try pixels(on: white) { context in
                fill(context, 220, button)
                write("打开 LINE", gray(80), at: 40, points: points)
            }
            return try XCTUnwrap(drawn.tallestMark(in: button))
        }
        let usual = try tallest(12, button: Self.box(10, 4, 280, 52))
        let sameLetters = try tallest(12, button: Self.box(4, 0, 292, 60))
        let largerLetters = try tallest(24, button: Self.box(10, 4, 280, 52))
        XCTAssertGreaterThan(usual, 6)
        XCTAssertFalse(LetterGrowth(standard: usual, largest: sameLetters).grew, "a bigger button passed for bigger letters")
        XCTAssertTrue(LetterGrowth(standard: usual, largest: largerLetters).grew, "letters twice the size did not count as grown: \(usual) -> \(largerLetters)")
    }

    func testAColorSwatchBesideReadableWordsIsNotTakenForPaleWords() throws {
        func ratio(_ ink: CGFloat) throws -> Double {
            let measured = try weakest(on: 28) { context in
                context.setFillColor(gray(50))
                context.fillEllipse(in: Self.box(20, 16, 22, 22))
                write("默认", gray(ink), at: 60)
            }
            return try XCTUnwrap(measured)
        }
        XCTAssertGreaterThanOrEqual(try ratio(240), Self.passing, "the swatch was measured as if it were a word (nightly audit of 12-29, the bubble color page)")
        XCTAssertLessThan(try ratio(80), Self.passing, "a swatch excused the pale word beside it")
    }

    func testPaleWordsInsideADarkBlockStillFail() throws {
        for (ink, readable) in [(CGFloat(255), true), (CGFloat(90), false)] {
            let ratio = try weakest(on: white) { context in
                fill(context, 30, Self.box(60, 14, 120, 32))
                write("撤回文件", gray(ink), at: 80)
            }
            XCTAssertEqual(try XCTUnwrap(ratio) >= Self.passing, readable, "\(ink) on a dark block measured \(String(describing: ratio))")
        }
    }

    func testTheShadeAroundAButtonIsNotTakenForPaleWords() throws {
        func ratio(_ ink: CGFloat) throws -> Double {
            let measured = try weakest(on: 20, ignoringEdges: true) { context in
                fill(context, 38, Self.box(0, 0, 300, 2))
                fill(context, 41, Self.box(0, 2, 300, 2))
                write("撤回这个文件", gray(ink), at: 60)
            }
            return try XCTUnwrap(measured)
        }
        XCTAssertGreaterThanOrEqual(try ratio(240), Self.passing, "the bar behind the button was measured as if it were a word (nightly audit of 12-29, next-18-done-action-file)")
        XCTAssertLessThan(try ratio(70), Self.passing, "the bar behind the button excused pale words")
    }

    func testCutWordsAreToldFromWholeOnesByTheirDots() throws {
        func drawn(_ text: String, points: CGFloat) throws -> DrawnWords {
            let measured = try pixels(on: white) { _ in write(text, gray(black), at: 10, points: points) }.words(in: page)
            return try XCTUnwrap(measured)
        }
        let whole = try drawn("合了先问你", points: 14)
        XCTAssertEqual(whole.ellipses, 0, "whole words count as cut: \(whole)")
        XCTAssertTrue(WordGrowth(standard: whole, largest: try drawn("合了先问你", points: 30)).showsEveryWord)
        let cut = try drawn("合了先问…", points: 30)
        XCTAssertEqual(cut.ellipses, 1, "the dots at the end were not seen: \(cut)")
        XCTAssertFalse(WordGrowth(standard: whole, largest: cut).showsEveryWord)
        XCTAssertFalse(WordGrowth(standard: whole, largest: try drawn("合了", points: 30)).showsEveryWord, "two of five characters passed for all")
    }

    func testALineUnderTheWordsIsNotCountedAsWords() throws {
        func length(line: Bool) throws -> CGFloat {
            let measured = try pixels(on: white) { context in
                write("ask", gray(black), at: 10)
                if line { fill(context, black, Self.box(5, 44, 190, 3)) }
            }.words(in: page)
            return try XCTUnwrap(measured).length
        }
        XCTAssertEqual(try length(line: true), try length(line: false), accuracy: 1, "a progress bar was counted as words (run 52519343839)")
    }

    func testTheRimOfAGlassButtonIsNotTakenForWords() throws {
        for (ink, readable) in [(CGFloat(240), true), (CGFloat(70), false)] {
            let ratio = try weakest(on: 30) { context in
                context.setStrokeColor(gray(75))
                context.setLineWidth(1)
                context.addPath(CGPath(roundedRect: page.insetBy(dx: 0.5, dy: 0.5), cornerWidth: 29, cornerHeight: 29, transform: nil))
                context.strokePath()
                write("挂断", gray(ink), at: 120)
            }
            XCTAssertEqual(try XCTUnwrap(ratio) >= Self.passing, readable, "\(ink) inside a rim measured \(String(describing: ratio)) (nightly audit of 2027-01-01, next-23-phone-live)")
        }
    }

    func testTheCornersOfABubbleAreNotTakenForWords() throws {
        for (ink, readable) in [(CGFloat(240), true), (CGFloat(95), false)] {
            let ratio = try weakest(on: 12) { context in
                context.setFillColor(gray(50))
                context.addPath(CGPath(roundedRect: page, cornerWidth: 20, cornerHeight: 20, transform: nil))
                context.fillPath()
                write("把三班车整理成 JSON", gray(ink), at: 40)
            }
            XCTAssertEqual(try XCTUnwrap(ratio) >= Self.passing, readable, "\(ink) in a bubble measured \(String(describing: ratio)) (nightly audit of 2027-01-01, next-5-chat-json)")
        }
    }

    func testTheDashesAroundAButtonAreNotTakenForWords() throws {
        for (ink, readable) in [(CGFloat(60), true), (CGFloat(170), false)] {
            let ratio = try weakest(on: white, ignoringEdges: true) { context in
                context.setStrokeColor(gray(170))
                context.setLineWidth(1)
                context.setLineDash(phase: 0, lengths: [2.5, 2.5])
                context.addPath(CGPath(roundedRect: Self.box(6, 6, 288, 48), cornerWidth: 20, cornerHeight: 20, transform: nil))
                context.strokePath()
                write("看看会删掉什么", gray(ink), at: 80)
            }
            XCTAssertEqual(try XCTUnwrap(ratio) >= Self.passing, readable, "\(ink) inside dashes measured \(String(describing: ratio)) (nightly audit of 2027-01-01, next-21-chat-delete-offered)")
        }
    }

    func testAPaleBlockOfWordsReachingTwoSidesStillCounts() throws {
        let ratio = try weakest(on: white) { context in
            fill(context, 200, Self.box(0, 0, 130, 60))
            write("看不清", gray(150), at: 30)
            write("清楚", gray(black), at: 200)
        }
        XCTAssertLessThan(try XCTUnwrap(ratio), Self.passing, "a filled block was taken for an outline and hid the pale words on it")
    }

    func testAnEmptyFrameProvesNothing() throws {
        let nothing = try weakest(on: white) { _ in }
        XCTAssertNil(nothing)
        let onlyACorner = try weakest(on: white, ignoringEdges: true) { context in
            fill(context, black, Self.box(0, 0, 10, 10))
        }
        XCTAssertNil(onlyACorner)
    }
}
