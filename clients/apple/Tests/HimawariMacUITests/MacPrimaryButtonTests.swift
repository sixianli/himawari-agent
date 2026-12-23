#if os(macOS)
import AppKit
import HimawariDesign
import SwiftUI
import Testing

@MainActor
@Suite struct MacPrimaryButtonTests {
    private static let visible = 2.0

    private func brightness(_ color: NSColor) -> Double {
        func linear(_ part: CGFloat) -> Double {
            part <= 0.04045 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(color.redComponent) + 0.7152 * linear(color.greenComponent) + 0.0722 * linear(color.blueComponent)
    }

    private func labelContrastBehindAnotherWindow<Dressed: View>(_ dressed: (Button<AnyView>) -> Dressed) async throws -> Double {
        let size = NSSize(width: 320, height: 120)
        let button = Button {} label: {
            AnyView(Text("OPEN IT").font(.system(size: 48, weight: .black)).frame(width: 260, height: 70))
        }
        let host = NSHostingView(rootView: dressed(button)
            .frame(width: size.width, height: size.height)
            .background(Color.hmSurface))
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(500))
        try #require(!window.isKeyWindow)
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        var shades: [Double] = []
        for x in (bitmap.pixelsWide / 4)..<(bitmap.pixelsWide * 3 / 4) {
            for y in (bitmap.pixelsHigh * 2 / 5)..<(bitmap.pixelsHigh * 3 / 5) {
                if let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) { shades.append(brightness(color)) }
            }
        }
        let lightest = try #require(shades.max())
        let darkest = try #require(shades.min())
        let contrast = (lightest + 0.05) / (darkest + 0.05)
        print("UNIT_TEST_DETAIL button behind another window contrast=\(contrast)")
        return contrast
    }

    @Test func aFilledButtonKeepsItsWordsBehindAnotherWindow() async throws {
        let glass = try await labelContrastBehindAnotherWindow { $0.prominentButton() }
        let bordered = try await labelContrastBehindAnotherWindow { $0.prominentButton(.bordered) }
        #expect(glass >= Self.visible)
        #expect(bordered >= Self.visible)
    }

    @Test func aLabelFixedToTheFillColorDisappearsBehindAnotherWindow() async throws {
        let glass = try await labelContrastBehindAnotherWindow { $0.buttonStyle(.glassProminent).foregroundStyle(Color.hmOnText) }
        let bordered = try await labelContrastBehindAnotherWindow {
            $0.buttonStyle(.borderedProminent).tint(Color.hmText).foregroundStyle(Color.hmOnText)
        }
        #expect(glass < Self.visible)
        #expect(bordered < Self.visible)
    }
}
#endif
