import HimawariCore
import HimawariDesign
import SwiftUI
#if os(macOS)
import AppKit
#endif

public struct ChatFileStatus: Equatable, Sendable {
    public let stage: ChatFileStage?
    public let paused: Bool

    public init(stage: ChatFileStage?, paused: Bool) {
        self.stage = stage
        self.paused = paused
    }
}

struct FileTile: View {
    let attachment: ShownAttachment

    var body: some View {
        VStack(spacing: DesignTokens.Chat.listGap) {
            Icon(FileType.icon(forName: attachment.name), size: DesignTokens.Chat.attachRowIcon)
                .foregroundStyle(Color.hmText)
            FileWords(attachment: attachment)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(DesignTokens.Chat.listMarkerGap)
    }
}

struct FileRow: View {
    let attachment: ShownAttachment

    var body: some View {
        PictureBesideWords {
            Icon(FileType.icon(forName: attachment.name), size: DesignTokens.Chat.attachRowIcon)
                .foregroundStyle(Color.hmText)
        } words: {
            VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
                FileWords(attachment: attachment)
            }
            .multilineTextAlignment(.leading)
        }
    }
}

struct FileWords: View {
    let attachment: ShownAttachment
    @Environment(\.chatFileStatus) private var status

    var body: some View {
        let shown = status?(attachment.ref)
        Group {
            Text(attachment.name)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmText)
            if shown?.paused != true, let fraction = SentFileStatus.fraction(shown) {
                ProgressView(value: fraction)
                    .tint(Color.hmText)
                    .accessibilityLabel(Text(L.text("chat.file.progress")))
            } else if let line = SentFileStatus.tileLine(attachment, shown) {
                Text(line)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }
}

enum ChatSentFileError: Error {
    case notKept
}

struct FilePage: View {
    let attachment: ShownAttachment
    @Environment(\.chatFileStatus) private var status
    @Environment(\.chatOpenSentFile) private var openSent
    @State private var opening = false
    @State private var openFailed = false
    #if os(iOS)
    @State private var viewing: FileViewerSession?
    #endif

    var body: some View {
        let shown = status?(attachment.ref)
        VStack(spacing: DesignTokens.Chat.sentPageGap) {
            Icon(FileType.icon(forName: attachment.name), size: DesignTokens.Chat.sentPageIcon)
                .foregroundStyle(Color.hmText)
                .accessibilityHidden(true)
            Text(attachment.name)
                .hmType(DesignTokens.TypeScale.body)
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmText)
                .multilineTextAlignment(.center)
            if let line = SentFileStatus.line(attachment, shown) {
                Text(line)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .multilineTextAlignment(.center)
            }
            if let fraction = SentFileStatus.fraction(shown) {
                ProgressView(value: fraction)
                    .tint(Color.hmText)
                    .accessibilityLabel(Text(L.text("chat.file.progress")))
            }
            if attachment.original != nil, let openSent {
                Button(L.text("chat.file.open")) { open(with: openSent) }
                    .buttonStyle(.bordered)
                    .disabled(opening)
                    .accessibilityIdentifier("chat.attachment.open")
            }
            if openFailed {
                Text(L.text("chat.file.openFailed"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmDanger)
            }
        }
        .padding(DesignTokens.Chat.sentPageGap)
        #if os(iOS)
        .fileViewer($viewing)
        #endif
    }

    private func open(with openSent: @escaping @MainActor @Sendable (ShownAttachment) async throws -> URL) {
        let attachment = attachment
        openFailed = false
        #if os(iOS)
        viewing = FileViewerSession(items: [
            FileViewerItem(id: attachment.original ?? attachment.ref, name: attachment.name, mediaType: "", sizeBytes: attachment.bytes) {
                try await openSent(attachment)
            },
        ])
        #elseif os(macOS)
        opening = true
        Task {
            defer { opening = false }
            do {
                NSWorkspace.shared.open(try await openSent(attachment))
            } catch {
                openFailed = true
            }
        }
        #endif
    }
}

enum SentFileStatus {
    static func tileLine(_ attachment: ShownAttachment, _ status: ChatFileStatus?) -> String? {
        if status?.paused == true { return L.text("chat.file.tile.paused") }
        switch status?.stage {
        case let .done(total, placed):
            return placed ? ChatFileSize.text(total) : L.text("chat.file.tile.unreadable")
        case let .placing(total):
            return ChatFileSize.text(total)
        case let .uploading(_, total):
            return ChatFileSize.text(total)
        case nil:
            return attachment.bytes.map(ChatFileSize.text)
        }
    }

    static func line(_ attachment: ShownAttachment, _ status: ChatFileStatus?) -> String? {
        switch status?.stage {
        case let .uploading(received, total):
            if status?.paused == true { return L.format("chat.file.paused", ChatFileSize.text(received)) }
            return L.format("chat.file.uploading", ChatFileSize.text(received), ChatFileSize.text(total))
        case let .placing(total):
            if status?.paused == true { return L.format("chat.file.paused", ChatFileSize.text(total)) }
            return L.text("chat.file.placing")
        case let .done(total, placed):
            return L.format(placed ? "chat.file.placed" : "chat.file.notPlaced", ChatFileSize.text(total))
        case nil:
            if status?.paused == true { return L.format("chat.file.paused", ChatFileSize.text(0)) }
            return attachment.bytes.map(ChatFileSize.text)
        }
    }

    static func fraction(_ status: ChatFileStatus?) -> Double? {
        guard case let .uploading(received, total) = status?.stage, total > 0 else { return nil }
        return min(1, Double(received) / Double(total))
    }
}
