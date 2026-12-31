#if os(iOS)
import QuickLookThumbnailing
import UIKit
import UniformTypeIdentifiers

public enum FileThumbnails {
    static let pageHeight: CGFloat = 340
    static let openingBytes = 600
    static let charactersAcross: CGFloat = 5

    public static func image(of url: URL, playsInWebView: Bool, size: CGSize, scale: CGFloat) async -> UIImage? {
        if playsInWebView { return await pageImage(url) }
        if isWords(url) { return await opening(of: url, side: size.width, scale: scale) }
        let request = QLThumbnailGenerator.Request(fileAt: url, size: size, scale: scale, representationTypes: .thumbnail)
        return try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
    }

    private static func isWords(_ url: URL) -> Bool {
        guard let type = UTType(filenameExtension: url.pathExtension) else { return false }
        return type.conforms(to: .plainText) || type.conforms(to: .sourceCode) || type.conforms(to: .json)
    }

    @concurrent
    private static func opening(of url: URL, side: CGFloat, scale: CGFloat) async -> UIImage? {
        guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? file.close() }
        guard let data = try? file.read(upToCount: openingBytes) else { return nil }
        let words = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let page = CGRect(x: 0, y: 0, width: side, height: side)
        let letter = side / (charactersAcross + 1)
        return UIGraphicsImageRenderer(bounds: page, format: format).image { context in
            UIColor.white.setFill()
            context.fill(page)
            (words as NSString).draw(
                in: page.insetBy(dx: letter / 2, dy: letter / 2),
                withAttributes: [.font: UIFont.systemFont(ofSize: letter), .foregroundColor: UIColor.black]
            )
        }
    }

    private static func pageImage(_ url: URL) async -> UIImage? {
        let sidecar = url.appendingPathExtension("page.jpg")
        if let kept = await keptPage(sidecar) { return kept }
        let side = await UIScreen.main.bounds.width
        guard let shot = await HTMLSnapshot.image(of: url, size: CGSize(width: side, height: pageHeight)) else { return nil }
        await keepPage(shot, at: sidecar)
        return shot
    }

    @concurrent
    private static func keptPage(_ sidecar: URL) async -> UIImage? {
        guard let kept = try? Data(contentsOf: sidecar) else { return nil }
        return UIImage(data: kept)?.preparingForDisplay()
    }

    @concurrent
    private static func keepPage(_ shot: UIImage, at sidecar: URL) async {
        try? shot.jpegData(compressionQuality: 0.8)?.write(to: sidecar, options: .atomic)
    }
}
#endif
#if os(macOS)
import AppKit
import QuickLookThumbnailing

public enum FileThumbnails {
    public static func image(of url: URL, size: CGSize, scale: CGFloat) async -> NSImage? {
        let request = QLThumbnailGenerator.Request(fileAt: url, size: size, scale: scale, representationTypes: .thumbnail)
        return try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).nsImage
    }
}
#endif
