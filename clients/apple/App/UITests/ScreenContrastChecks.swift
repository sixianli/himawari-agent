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

    func testAnEmptyFrameProvesNothing() throws {
        let nothing = try weakest(on: white) { _ in }
        XCTAssertNil(nothing)
        let onlyACorner = try weakest(on: white, ignoringEdges: true) { context in
            fill(context, black, Self.box(0, 0, 10, 10))
        }
        XCTAssertNil(onlyACorner)
    }
}
