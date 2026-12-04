#if canImport(AppKit)
import HimawariCore
import HimawariDesign
@testable import HimawariManage
import SwiftUI
import XCTest

@MainActor
final class RowIconSizeTests: XCTestCase {
    private let scale: CGFloat = 4
    private let tolerance: CGFloat = 0.6
    private let spreadTolerance: CGFloat = 1

    private func inkLongerSide(_ name: IconName) -> CGFloat? {
        if name.drawnFromTabler {
            guard let svg = GlyphRaster.uncompiledTabler(name.rawValue) else { return nil }
            let side = RowIconInk.tablerSide(name.rawValue, ink: DesignTokens.IconSize.listRow * RowIcon.inkShare)
            let pixels = Int((side * scale).rounded(.up))
            guard let context = CGContext(
                data: nil,
                width: pixels,
                height: pixels,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return nil }
            context.scaleBy(x: scale, y: scale)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
            svg.draw(in: CGRect(x: 0, y: 0, width: side, height: side))
            NSGraphicsContext.restoreGraphicsState()
            guard let image = context.makeImage() else { return nil }
            return inkLongerSide(of: image)
        }
        let renderer = ImageRenderer(content: RowIcon(name).foregroundStyle(Color.black).environment(\.dynamicTypeSize, .large))
        renderer.scale = scale
        guard let image = renderer.cgImage else { return nil }
        return inkLongerSide(of: image)
    }

    private func inkLongerSide(of image: CGImage) -> CGFloat? {
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        var xs: [Int] = []
        var ys: [Int] = []
        for y in 0..<height {
            for x in 0..<width where pixels[(y * width + x) * 4 + 3] > 16 {
                xs.append(x)
                ys.append(y)
            }
        }
        guard let minX = xs.min(), let maxX = xs.max(), let minY = ys.min(), let maxY = ys.max() else { return nil }
        return CGFloat(max(maxX - minX + 1, maxY - minY + 1)) / scale
    }

    private func spread(_ names: [IconName]) -> (sizes: [String: CGFloat], spread: CGFloat) {
        var sizes: [String: CGFloat] = [:]
        for name in names {
            sizes[name.rawValue] = inkLongerSide(name) ?? 0
        }
        let values = Array(sizes.values)
        return (sizes, (values.max() ?? 0) - (values.min() ?? 0))
    }

    func testThePhotosAndFilesListDrawsEveryFileKindAtTheSameVisibleSize() {
        let names = OwnerFile.Kind.allCases.map(M.fileIcon)
        XCTAssertTrue(names.contains(.fileText))
        XCTAssertTrue(names.contains(.photo))
        XCTAssertTrue(names.contains(.world))
        let measured = spread(names)
        XCTAssertFalse(measured.sizes.values.contains(0), "\(measured.sizes)")
        XCTAssertLessThanOrEqual(measured.spread, spreadTolerance, "\(measured.sizes.sorted { $0.key < $1.key })")
    }

    func testEveryRowIconInTheAppHasTheSameVisibleSize() {
        let measured = spread(IconName.allCases)
        XCTAssertFalse(measured.sizes.values.contains(0), "\(measured.sizes.filter { $0.value == 0 })")
        XCTAssertLessThanOrEqual(measured.spread, spreadTolerance, "\(measured.sizes.sorted { $0.value < $1.value })")
        let expected = DesignTokens.IconSize.listRow * RowIcon.inkShare
        for (name, size) in measured.sizes {
            XCTAssertEqual(size, expected, accuracy: tolerance, name)
        }
    }
}
#endif
