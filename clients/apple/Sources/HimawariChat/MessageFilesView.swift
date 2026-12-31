import HimawariCore
import HimawariDesign
import SwiftUI

enum MessageFileStyle {
    static func detail(_ file: MessageFile) -> String {
        let described = FileType.describe(name: file.name, bytes: file.sizeBytes)
        return file.playsInWebView ? L.format("chat.file.detail.play", described) : described
    }
}

public struct ChatFileChanges {
    public let page: @MainActor (MessageFile) -> AnyView
    public let notePage: @MainActor (MessageFile) -> AnyView
    public let undone: @MainActor (MessageFile) -> Bool
    public let loadUndone: @MainActor () async -> Void

    public init(
        page: @escaping @MainActor (MessageFile) -> AnyView,
        notePage: (@MainActor (MessageFile) -> AnyView)? = nil,
        undone: @escaping @MainActor (MessageFile) -> Bool = { _ in false },
        loadUndone: @escaping @MainActor () async -> Void = {}
    ) {
        self.page = page
        self.notePage = notePage ?? page
        self.undone = undone
        self.loadUndone = loadUndone
    }
}

struct MessageFilesView: View {
    let files: [MessageFile]
    let open: (_ file: MessageFile, _ group: [MessageFile]) -> Void
    var openChanges: ((MessageFile) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            ForEach(files) { file in
                #if os(iOS)
                if file.kind == .image {
                    FilePreviewCard(file: file) { open(file, files) }
                        .accessibilityIdentifier("chat.file.\(file.fileId)")
                } else {
                    FileCard(file: file) { open(file, files) }
                }
                #else
                if file.hasEarlierVersions, let openChanges {
                    FileCard(file: file) { open(file, files) }
                        .contextMenu { Button(L.text("chat.file.changes")) { openChanges(file) } }
                        .accessibilityAction(named: Text(L.text("chat.file.changes"))) { openChanges(file) }
                } else {
                    FileCard(file: file) { open(file, files) }
                }
                #endif
            }
        }
    }
}

struct FileCard: View {
    let file: MessageFile
    let open: () -> Void
    @ScaledMetric(relativeTo: .body) private var padding = DesignTokens.Chat.fileCardPadding

    var body: some View {
        Button(action: open) {
            HStack(spacing: padding) {
                FileThumbnail(file: file)
                VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                    Text(file.name)
                        .font(.body)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Text(MessageFileStyle.detail(file))
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                }
                Spacer(minLength: 0)
            }
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.hmFill, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text("\(file.name), \(MessageFileStyle.detail(file))"))
        .accessibilityIdentifier("chat.file.\(file.fileId)")
    }
}

struct FileThumbnail: View {
    let file: MessageFile
    @ScaledMetric(relativeTo: .body) private var side = DesignTokens.Chat.fileTile
    #if os(iOS)
    @Environment(\.chatFilePreview) private var copy
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    #endif

    var body: some View {
        ZStack {
            FileTypeTile(name: file.name, mimeType: file.mediaType)
            #if os(iOS)
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .frame(width: side, height: side)
                    .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.fileTileRadius, style: .continuous))
                    .transition(.opacity)
            }
            #endif
        }
        .frame(width: side, height: side)
        #if os(iOS)
        .task(id: file.fileId) {
            guard let copy, let url = await copy(file) else { return }
            image = await FileThumbnails.image(of: url, playsInWebView: file.playsInWebView, size: CGSize(width: side, height: side), scale: scale)
        }
        #endif
    }
}
