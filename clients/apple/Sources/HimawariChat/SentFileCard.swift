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

struct SentFileCard: View {
    let attachment: ShownAttachment
    @Environment(\.chatFileStatus) private var status

    var body: some View {
        let shown = status?(attachment.ref)
        HStack(spacing: DesignTokens.Chat.listMarkerGap) {
            Icon(FileType.icon(forName: attachment.name), size: DesignTokens.Chat.attachRowIcon)
                .foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: 4) {
                Text(attachment.name)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmText)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let line = Self.line(attachment, shown) {
                    Text(line)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
                if let fraction = Self.fraction(shown) {
                    ProgressView(value: fraction)
                        .tint(Color.hmText)
                        .accessibilityLabel(Text(L.text("chat.file.progress")))
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DesignTokens.ProcessRow.fileCardPaddingX)
        .padding(.vertical, DesignTokens.ProcessRow.fileCardPaddingY)
        .frame(maxWidth: DesignTokens.ProcessRow.fileCardWidth, alignment: .leading)
        .hmRaised(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous), fill: Color.hmSurface, shadow: DesignTokens.Shadows.lift)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("chat.attachment.tile")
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
