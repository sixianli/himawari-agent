import HimawariCore
import HimawariDesign
import SwiftUI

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
    @Environment(\.chatFileStatus) private var status

    var body: some View {
        let shown = status?(attachment.ref)
        VStack(spacing: DesignTokens.Chat.listGap) {
            Icon(FileType.icon(forName: attachment.name), size: DesignTokens.Chat.attachRowIcon)
                .foregroundStyle(Color.hmText)
            Text(attachment.name)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmText)
                .lineLimit(1)
                .truncationMode(.middle)
            if shown?.paused != true, let fraction = SentFileStatus.fraction(shown) {
                ProgressView(value: fraction)
                    .tint(Color.hmText)
                    .accessibilityLabel(Text(L.text("chat.file.progress")))
            } else if let line = SentFileStatus.tileLine(attachment, shown) {
                Text(line)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
            }
        }
        .padding(DesignTokens.Chat.listMarkerGap)
    }
}

struct FilePage: View {
    let attachment: ShownAttachment
    @Environment(\.chatFileStatus) private var status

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
        }
        .padding(DesignTokens.Chat.sentPageGap)
        .accessibilityElement(children: .combine)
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
