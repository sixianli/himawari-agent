import SwiftUI

public struct FilePicture: View {
    private let id: String
    private let name: String
    private let mediaType: String?
    private let playsInWebView: Bool
    private let size: CGSize
    private let copy: @MainActor () async -> URL?
    @Environment(\.displayScale) private var scale
    #if os(iOS)
    @State private var image: UIImage?
    #else
    @State private var image: NSImage?
    #endif

    public init(id: String, name: String, mediaType: String?, playsInWebView: Bool, size: CGSize = CGSize(width: PageLayout.pictureSide, height: PageLayout.pictureSide), copy: @escaping @MainActor () async -> URL?) {
        self.id = id
        self.name = name
        self.mediaType = mediaType
        self.playsInWebView = playsInWebView
        self.size = size
        self.copy = copy
    }

    public var body: some View {
        Color.hmFill
            .overlay(alignment: isPhoto ? .center : .topLeading) {
                if let image {
                    shown(image)
                        .resizable()
                        .scaledToFill()
                }
            }
            .overlay { if image == nil { kind } }
            .clipped()
            .accessibilityHidden(true)
            .task(id: id) {
                guard let url = await copy() else { return }
                #if os(iOS)
                image = await FileThumbnails.image(of: url, playsInWebView: playsInWebView, size: size, scale: scale)
                #else
                image = await FileThumbnails.image(of: url, size: size, scale: scale)
                #endif
            }
    }

    #if os(iOS)
    private func shown(_ image: UIImage) -> Image { Image(uiImage: image) }
    #else
    private func shown(_ image: NSImage) -> Image { Image(nsImage: image) }
    #endif

    private var isPhoto: Bool {
        mediaType?.hasPrefix("image/") ?? false
    }

    private var kind: some View {
        Icon(FileType.icon(forName: name, mimeType: mediaType), size: DesignTokens.IconSize.listRow)
            .foregroundStyle(Color.hmText)
    }
}

extension View {
    public func pictureEdge(radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return clipShape(shape)
            .overlay { shape.strokeBorder(Color.hmSeparator, lineWidth: PageLayout.pictureEdge) }
    }
}
