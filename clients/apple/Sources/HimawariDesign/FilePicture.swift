import SwiftUI

public struct FilePicture: View {
    private let id: String
    private let name: String
    private let mediaType: String?
    private let playsInWebView: Bool
    private let copy: @MainActor () async -> URL?
    #if os(iOS)
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    #endif

    public init(id: String, name: String, mediaType: String?, playsInWebView: Bool, copy: @escaping @MainActor () async -> URL?) {
        self.id = id
        self.name = name
        self.mediaType = mediaType
        self.playsInWebView = playsInWebView
        self.copy = copy
    }

    public var body: some View {
        Color.hmFill
            .overlay(alignment: isPhoto ? .center : .top) {
                #if os(iOS)
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                } else {
                    kind
                }
                #else
                kind
                #endif
            }
            .clipped()
            .accessibilityHidden(true)
            #if os(iOS)
            .task(id: id) {
                guard let url = await copy() else { return }
                let side = PageLayout.pictureSide
                image = await FileThumbnails.image(of: url, playsInWebView: playsInWebView, size: CGSize(width: side, height: side), scale: scale)
            }
            #endif
    }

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
