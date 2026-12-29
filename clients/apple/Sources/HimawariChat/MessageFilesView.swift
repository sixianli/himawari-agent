import HimawariCore
import HimawariDesign
import SwiftUI

enum MessageFileStyle {
    static func detail(_ file: MessageFile) -> String {
        let described = FileType.describe(name: file.name, bytes: file.sizeBytes)
        return file.playsInWebView ? L.format("chat.file.detail.play", described) : described
    }
}

public struct FileChangeCounts: Sendable, Equatable {
    public let added: Int?
    public let removed: Int?

    public init(added: Int?, removed: Int?) {
        self.added = added
        self.removed = removed
    }
}

public struct ChatFileChanges {
    public let counts: @MainActor (MessageFile) async -> FileChangeCounts?
    public let page: @MainActor (MessageFile) -> AnyView
    public let notePage: @MainActor (MessageFile) -> AnyView
    public let undone: @MainActor (MessageFile) -> Bool
    public let loadUndone: @MainActor () async -> Void

    public init(
        counts: @escaping @MainActor (MessageFile) async -> FileChangeCounts?,
        page: @escaping @MainActor (MessageFile) -> AnyView,
        notePage: (@MainActor (MessageFile) -> AnyView)? = nil,
        undone: @escaping @MainActor (MessageFile) -> Bool = { _ in false },
        loadUndone: @escaping @MainActor () async -> Void = {}
    ) {
        self.counts = counts
        self.page = page
        self.notePage = notePage ?? page
        self.undone = undone
        self.loadUndone = loadUndone
    }
}

struct MessageFilesView: View {
    let files: [MessageFile]
    let open: (_ file: MessageFile, _ group: [MessageFile]) -> Void
    var changes: (@MainActor (MessageFile) async -> FileChangeCounts?)? = nil
    var openChanges: ((MessageFile) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            ForEach(files) { file in
                VStack(alignment: .leading, spacing: 0) {
                    #if os(iOS)
                    if file.kind == .image {
                        FilePreviewCard(file: file) { open(file, files) }
                            .accessibilityIdentifier("chat.file.\(file.fileId)")
                    } else {
                        FileCard(file: file) { open(file, files) }
                    }
                    #else
                    FileCard(file: file) { open(file, files) }
                    #endif
                    if file.hasEarlierVersions, let changes, let openChanges {
                        FileChangesLink(file: file, counts: changes) { openChanges(file) }
                    }
                }
            }
        }
    }
}

struct FileChangesLink: View {
    let file: MessageFile
    let counts: @MainActor (MessageFile) async -> FileChangeCounts?
    let open: () -> Void
    @State private var loaded: FileChangeCounts?
    @ScaledMetric(relativeTo: .body) private var padding = DesignTokens.Chat.fileCardPadding

    var body: some View {
        Button(action: open) {
            HStack {
                Text(L.text("chat.file.changes"))
                    .font(.subheadline)
                    .foregroundStyle(Color.hmText)
                Spacer(minLength: 0)
                if let added = loaded?.added, let removed = loaded?.removed {
                    (Text("+\(added)").foregroundStyle(DesignTokens.Colors.success.color) + Text(" \u{2212}\(removed)").foregroundStyle(DesignTokens.Colors.danger.color))
                        .font(.subheadline.monospacedDigit())
                }
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, padding)
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text(spoken))
        .accessibilityIdentifier("chat.file.changes.\(file.fileId)")
        .task(id: file.fileId) {
            loaded = await counts(file)
        }
    }

    private var spoken: String {
        guard let added = loaded?.added, let removed = loaded?.removed else { return L.format("chat.file.changes.spoken", file.name) }
        return L.format("chat.file.changes.counted", file.name, String(added), String(removed))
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
