import Foundation
import HimawariChat
import HimawariCore
#if os(iOS)
import ImageIO
import UniformTypeIdentifiers
#endif

enum E2EAttachment {
    static let bytesVariable = "HIMAWARI_E2E_ATTACH_BYTES"
    static let nameVariable = "HIMAWARI_E2E_ATTACH_NAME"
    static let screenshotVariable = "HIMAWARI_E2E_SCREENSHOT_BYTES"
    static let screenshotCountVariable = "HIMAWARI_E2E_SCREENSHOT_COUNT"

    @concurrent
    static func launched() async -> [ChatAttachment] {
        await requested() + requestedScreenshot()
    }

    static func requested(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> [ChatAttachment] {
        guard let raw = environment[bytesVariable], let bytes = Int(raw), bytes > 0,
              let shelf = try? ChatFileShelf.applicationSupport()
        else { return [] }
        let name = environment[nameVariable] ?? "e2e-attachment.md"
        let id = "e2e-attachment-\(bytes)"
        guard let kept = try? shelf.keep(content(bytes: bytes), named: name, id: id) else { return [] }
        return [ChatAttachment(id: id, name: name, content: .file(kept), originalBytes: bytes)]
    }

    static func requestedScreenshot(_ environment: [String: String] = ProcessInfo.processInfo.environment) async -> [ChatAttachment] {
        #if os(iOS)
        guard let smallest = environment[screenshotVariable].flatMap(Int.init) else { return [] }
        let count = environment[screenshotCountVariable].flatMap(Int.init) ?? 1
        var photos: [ChatAttachment] = []
        for extra in 0..<count {
            let bytes = smallest + extra * 30_000
            guard let data = screenshot(bytes: bytes),
                  let photo = await AttachReader.image(data: data, name: "screenshot-e2e.png", id: "e2e-screenshot-\(bytes)")
            else { return photos }
            photos.append(photo)
        }
        return photos
        #else
        return []
        #endif
    }

    static func content(bytes: Int) -> Data {
        var state: UInt64 = 0x9E37_79B9_7F4A_7C15
        var data = Data(capacity: bytes + MemoryLayout<UInt64>.size)
        while data.count < bytes {
            state ^= state << 13
            state ^= state >> 7
            state ^= state << 17
            withUnsafeBytes(of: state.littleEndian) { data.append(contentsOf: $0) }
        }
        return data.prefix(bytes)
    }

    #if os(iOS)
    static func screenshot(bytes: Int) -> Data? {
        let channels = 3
        let side = Int((Double(bytes) / Double(channels)).squareRoot())
        let pixels = Data(content(bytes: side * side * channels))
        guard side > 0,
              let provider = CGDataProvider(data: pixels as CFData),
              let image = CGImage(
                  width: side,
                  height: side,
                  bitsPerComponent: 8,
                  bitsPerPixel: 8 * channels,
                  bytesPerRow: side * channels,
                  space: CGColorSpaceCreateDeviceRGB(),
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: false,
                  intent: .defaultIntent
              )
        else { return nil }
        let png = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(png, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? png as Data : nil
    }
    #endif
}
