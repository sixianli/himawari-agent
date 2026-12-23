#if os(iOS)
import QuickLookThumbnailing
import UIKit

public enum FileThumbnails {
    static let pageHeight: CGFloat = 340

    public static func image(of url: URL, playsInWebView: Bool, size: CGSize, scale: CGFloat) async -> UIImage? {
        if playsInWebView { return await pageImage(url) }
        let request = QLThumbnailGenerator.Request(fileAt: url, size: size, scale: scale, representationTypes: .thumbnail)
        return try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
    }

    private static func pageImage(_ url: URL) async -> UIImage? {
        let sidecar = url.appendingPathExtension("preview.jpg")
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
