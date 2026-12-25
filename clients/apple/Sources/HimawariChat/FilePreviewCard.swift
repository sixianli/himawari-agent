import HimawariCore
import HimawariDesign
import SwiftUI

#if os(iOS)
import UIKit

struct FilePreviewCard: View {
    nonisolated static let height: CGFloat = 170
    nonisolated static let pixels = 900

    let file: MessageFile
    let open: () -> Void
    @Environment(\.chatFilePreview) private var copy
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 0) {
                ZStack {
                    Color.hmFill
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                    } else if failed || copy == nil {
                        FileTypeTile(name: file.name, mimeType: file.mediaType)
                    } else {
                        ProgressView()
                    }
                }
                .frame(maxWidth: .infinity)
                .frame(height: Self.height)
                .clipped()
                HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(file.name)
                            .font(.body)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        Text(MessageFileStyle.detail(file))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Color.hmFill)
            .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text("\(file.name), \(MessageFileStyle.detail(file))"))
        .task(id: file.fileId) { await load() }
    }

    private func load() async {
        guard let copy, let url = await copy(file) else {
            failed = true
            return
        }
        image = await Self.photoImage(url)
        failed = image == nil
    }

    private static func photoImage(_ url: URL) async -> UIImage? {
        let data = await Task.detached(priority: .utility) { () -> Data? in
            guard let original = try? Data(contentsOf: url) else { return nil }
            return ImageDownsampling.jpeg(original, maxPixels: pixels, quality: 0.8)
        }.value
        return data.flatMap { UIImage(data: $0) }
    }

    static func pageImage(_ url: URL) async -> UIImage? {
        let sidecar = url.appendingPathExtension("preview.jpg")
        if let kept = await keptPage(sidecar) { return kept }
        let side = UIScreen.main.bounds.width
        guard let shot = await HTMLSnapshot.image(of: url, size: CGSize(width: side, height: height * 2)) else { return nil }
        Task { await keepPage(shot, at: sidecar) }
        return shot
    }

    @concurrent
    private static func keptPage(_ sidecar: URL) async -> UIImage? {
        guard let kept = try? Data(contentsOf: sidecar) else { return nil }
        return UIImage(data: kept)
    }

    @concurrent
    private static func keepPage(_ shot: UIImage, at sidecar: URL) async {
        try? shot.jpegData(compressionQuality: 0.8)?.write(to: sidecar, options: .atomic)
    }
}
#endif

#if os(iOS)
import QuickLookThumbnailing

enum FileThumbnails {
    static func image(of url: URL, playsInWebView: Bool, side: CGFloat, scale: CGFloat) async -> UIImage? {
        if playsInWebView { return await FilePreviewCard.pageImage(url) }
        let request = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: side, height: side), scale: scale, representationTypes: .thumbnail)
        return try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
    }
}
#endif
