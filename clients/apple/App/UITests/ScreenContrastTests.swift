import UIKit
import XCTest

@MainActor
final class ScreenContrastTests: XCTestCase {
    private static let passing = 4.5
    private var page: CGRect { Self.box(0, 0, 300, 60) }
    private let white: CGFloat = 255
    private let black: CGFloat = 0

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

    private func write(_ text: String, _ color: CGColor, at x: CGFloat) {
        let attributes: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 15), .foregroundColor: UIColor(cgColor: color)]
        NSAttributedString(string: text, attributes: attributes).draw(at: CGPoint(x: x, y: 20))
    }

    private func weakest(on background: CGFloat, ignoringEdges: Bool = false, _ draw: (CGContext) -> Void) throws -> Double? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = true
        format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(size: page.size, format: format).image { context in
            fill(context.cgContext, background, page)
            draw(context.cgContext)
        }
        let picture = try XCTUnwrap(image.cgImage)
        let pixels = try XCTUnwrap(ScreenPixels(picture, pointWidth: page.width))
        return pixels.weakestMark(in: page, ignoringEdges: ignoringEdges)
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

    func testAnEmptyFrameProvesNothing() throws {
        let nothing = try weakest(on: white) { _ in }
        XCTAssertNil(nothing)
        let onlyACorner = try weakest(on: white, ignoringEdges: true) { context in
            fill(context, black, Self.box(0, 0, 10, 10))
        }
        XCTAssertNil(onlyACorner)
    }
}
