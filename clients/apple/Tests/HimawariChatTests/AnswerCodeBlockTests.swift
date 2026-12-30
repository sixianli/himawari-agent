#if os(macOS)
import AppKit
import HimawariDesign
import SwiftUI
import Testing
@testable import HimawariChat

@MainActor
@Suite struct AnswerCodeBlockTests {
    private static let scale: CGFloat = 2

    private func space(rightOf view: some View) throws -> CGFloat {
        let renderer = ImageRenderer(content: view.background(Color.white).environment(\.colorScheme, .light))
        renderer.scale = Self.scale
        let picture = try #require(renderer.cgImage)
        let bitmap = NSBitmapImageRep(cgImage: picture)
        let inked = (0 ..< picture.width).last { x in
            (0 ..< picture.height).contains { y in (bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)?.brightnessComponent ?? 1) < 0.8 }
        }
        return CGFloat(picture.width - 1 - (try #require(inked, "the copy icon was not drawn"))) / Self.scale
    }

    private func height(language: String?) -> CGFloat {
        let block = AnswerCodeBlock(language: language, code: "one line") { _ in }.frame(width: 300).fixedSize(horizontal: false, vertical: true)
        let host = NSHostingView(rootView: block)
        host.layoutSubtreeIfNeeded()
        return host.fittingSize.height
    }

    @Test func theCopyIconStaysInsideTheBlock() throws {
        let left = try space(rightOf: AnswerCodeBlock(language: nil, code: "one line") { _ in }.buttons)
        #expect(left >= DesignTokens.Chat.codePadding - 4, "the icon ends \(left) points before the edge of the block")
    }

    @Test func aBlockWithoutALanguageHasNoEmptyRowAboveItsFirstLine() {
        let plain = height(language: nil)
        #expect(abs(plain - AnswerCodeBlock.firstLineHeight) < 2, "one line of code takes \(plain) points")
        #expect(height(language: "python") >= plain + 10)
    }
}
#endif
