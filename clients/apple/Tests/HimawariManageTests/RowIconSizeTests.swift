#if canImport(AppKit)
import HimawariCore
import HimawariDesign
@testable import HimawariManage
import SwiftUI
import XCTest

@MainActor
final class RowIconSizeTests: XCTestCase {
    private let scale: CGFloat = 4
    private let tolerance: CGFloat = 0.5

    private struct Drawn {
        let plate: CGRect
        let glyph: CGRect?
    }

    private func draw(_ name: IconName) -> Drawn? {
        let renderer = ImageRenderer(content: RowIcon(name).environment(\.dynamicTypeSize, .large))
        renderer.scale = scale
        guard let image = renderer.cgImage else { return nil }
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
        var plate: (Int, Int, Int, Int)?
        var glyph: (Int, Int, Int, Int)?
        func grow(_ box: (Int, Int, Int, Int)?, _ x: Int, _ y: Int) -> (Int, Int, Int, Int) {
            guard let box else { return (x, y, x, y) }
            return (min(box.0, x), min(box.1, y), max(box.2, x), max(box.3, y))
        }
        for y in 0..<height {
            for x in 0..<width {
                let at = (y * width + x) * 4
                guard pixels[at + 3] > 200 else { continue }
                plate = grow(plate, x, y)
                if pixels[at] > 235, pixels[at + 1] > 235, pixels[at + 2] > 235 {
                    glyph = grow(glyph, x, y)
                }
            }
        }
        guard let plate else { return nil }
        func rect(_ box: (Int, Int, Int, Int)) -> CGRect {
            CGRect(
                x: CGFloat(box.0) / scale,
                y: CGFloat(box.1) / scale,
                width: CGFloat(box.2 - box.0 + 1) / scale,
                height: CGFloat(box.3 - box.1 + 1) / scale
            )
        }
        return Drawn(plate: rect(plate), glyph: glyph.map(rect))
    }

    private func checkSamePlate(_ names: [IconName]) {
        for name in names {
            guard let drawn = draw(name) else {
                XCTFail("\(name.rawValue) drew nothing")
                continue
            }
            XCTAssertEqual(drawn.plate.width, RowIcon.size, accuracy: tolerance, name.rawValue)
            XCTAssertEqual(drawn.plate.height, RowIcon.size, accuracy: tolerance, name.rawValue)
            if !name.drawnFromTabler {
                guard let glyph = drawn.glyph else {
                    XCTFail("\(name.rawValue) has no white line on its plate")
                    continue
                }
                XCTAssertTrue(drawn.plate.insetBy(dx: 1, dy: 1).contains(glyph), "\(name.rawValue) \(glyph) leaves \(drawn.plate)")
            }
        }
    }

    func testThePhotosAndFilesListPutsEveryFileKindOnTheSamePlate() {
        let names = OwnerFile.Kind.allCases.map(M.fileIcon)
        XCTAssertTrue(names.contains(.fileText))
        XCTAssertTrue(names.contains(.photo))
        XCTAssertTrue(names.contains(.world))
        checkSamePlate(names)
    }

    func testEveryRowIconInTheAppSitsOnTheSamePlate() {
        checkSamePlate(IconName.allCases)
    }
}
#endif
