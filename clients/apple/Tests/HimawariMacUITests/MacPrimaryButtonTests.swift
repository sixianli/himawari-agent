#if os(macOS)
import AppKit
import HimawariDesign
@testable import HimawariMacUI
import SwiftUI
import Testing

@MainActor
@Suite struct MacPrimaryButtonTests {
    private static let readable = 4.5

    private func brightness(_ color: NSColor) -> Double {
        func linear(_ part: CGFloat) -> Double {
            part <= 0.04045 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(color.redComponent) + 0.7152 * linear(color.greenComponent) + 0.0722 * linear(color.blueComponent)
    }

    private func labelContrast(_ kind: ProminentButtonKind, inFront: Bool, appearance: NSAppearance.Name) async throws -> Double {
        let size = NSSize(width: 320, height: 120)
        let host = NSHostingView(rootView: Button {} label: {
            Text("OPEN IT").font(.system(size: 48, weight: .black)).frame(width: 260, height: 70)
        }
        .prominentButton(kind)
        .tint(Color.hmText)
        .frame(width: size.width, height: size.height)
        .background(Color.hmSurface))
        host.frame = NSRect(origin: .zero, size: size)
        let window = MacDemoWindow(contentRect: host.frame, styleMask: [.titled], inFront: inFront)
        defer { window.close() }
        window.appearance = NSAppearance(named: appearance)
        window.contentView = host
        window.orderFrontRegardless()
        if inFront { window.makeKey() }
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(500))
        let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let label = (bitmap.pixelsWide / 4)..<(bitmap.pixelsWide * 3 / 4)
        let rows = (bitmap.pixelsHigh * 2 / 5)..<(bitmap.pixelsHigh * 3 / 5)
        var shades: [Double] = []
        for x in label {
            for y in rows {
                if let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) { shades.append(brightness(color)) }
            }
        }
        let lightest = try #require(shades.max())
        let darkest = try #require(shades.min())
        return (lightest + 0.05) / (darkest + 0.05)
    }

    @Test(arguments: [true, false], [NSAppearance.Name.aqua, .darkAqua])
    func aFilledButtonReadsWhetherOrNotItsWindowIsInFront(inFront: Bool, appearance: NSAppearance.Name) async throws {
        for kind in [ProminentButtonKind.glass, .bordered, .secondary] {
            let contrast = try await labelContrast(kind, inFront: inFront, appearance: appearance)
            print("UNIT_TEST_DETAIL filled button \(kind) front=\(inFront) \(appearance.rawValue) contrast=\(contrast)")
            #expect(contrast >= Self.readable)
        }
    }
}
#endif
