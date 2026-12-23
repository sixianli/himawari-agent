import HimawariCore
import HimawariDesign
import SwiftUI

struct FileChangeNote: View {
    let message: ThreadMessage
    let counts: (@MainActor (MessageFile) async -> FileChangeCounts?)?
    let undone: (@MainActor (MessageFile) -> Bool)?
    let open: ((MessageFile) -> Void)?
    @Environment(\.chatOpensDoneActions) private var openDoneActions
    @ScaledMetric(relativeTo: .body) private var padding = DesignTokens.Chat.fileCardPadding

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Icon(.infoCircle, size: DesignTokens.IconSize.chevron)
                    .accessibilityHidden(true)
                Text(header)
            }
            .font(.footnote)
            .foregroundStyle(Color.hmMuted)
            Text(Self.title(message.files))
                .font(.body.weight(.semibold))
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 0) {
                ForEach(message.files) { file in
                    Divider()
                    FileChangeNoteRow(file: file, counts: counts, undone: undone?(file) ?? false, open: open)
                }
                Divider()
            }
            Text(L.text("chat.fileNote.footer"))
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
                .fixedSize(horizontal: false, vertical: true)
            if let openDoneActions {
                Button(L.text("chat.fileNote.doneActions")) { openDoneActions() }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.hmText)
                    .frame(minHeight: DesignTokens.Size.minTapTarget)
                    .accessibilityIdentifier("chat.fileNote.doneActions")
            }
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous).strokeBorder(Color.hmFill))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(L.text("chat.fileNote.label")))
        .accessibilityIdentifier("chat.fileNote.\(message.messageId)")
    }

    private var header: String {
        guard let date = BubbleDates.date(message.committedAt) else { return L.text("chat.fileNote.label") }
        return L.text("chat.fileNote.label") + " · " + date.formatted(date: .omitted, time: .shortened)
    }

    static func title(_ files: [MessageFile]) -> String {
        L.format(files.allSatisfy { $0.version == 1 } ? "chat.fileNote.created" : "chat.fileNote.changed", files.count)
    }

    static func kind(_ file: MessageFile) -> String {
        L.text(file.version == 1 ? "chat.fileNote.kind.created" : "chat.fileNote.kind.modified")
    }
}

struct FileChangeNoteRow: View {
    let file: MessageFile
    let counts: (@MainActor (MessageFile) async -> FileChangeCounts?)?
    let undone: Bool
    let open: ((MessageFile) -> Void)?
    @State private var loaded: FileChangeCounts?

    var body: some View {
        Button {
            open?(file)
        } label: {
            HStack(spacing: 10) {
                FileTypeTile(name: file.name, mimeType: file.mediaType)
                    .frame(width: DesignTokens.Size.minTapTarget * 0.6, height: DesignTokens.Size.minTapTarget * 0.6)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name)
                        .font(.subheadline)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(FileChangeNote.kind(file))
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                }
                Spacer(minLength: 8)
                if undone {
                    Text(L.text("chat.fileNote.undone"))
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                } else if let added = loaded?.added, let removed = loaded?.removed {
                    (Text("+\(added)").foregroundStyle(DesignTokens.Colors.success.color) + Text(" \u{2212}\(removed)").foregroundStyle(DesignTokens.Colors.danger.color))
                        .font(.footnote.monospacedDigit())
                }
            }
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
            .contentShape(Rectangle())
        }
        .disabled(open == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(spoken))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("chat.fileNote.file.\(file.fileId)")
        .task(id: file.fileId) {
            guard let counts else { return }
            loaded = await counts(file)
        }
    }

    private var spoken: String {
        var parts = [L.format("chat.fileNote.row.spoken", file.name, FileChangeNote.kind(file))]
        if undone {
            parts.append(L.text("chat.fileNote.undone"))
        } else if let added = loaded?.added, let removed = loaded?.removed {
            parts.append(L.format("chat.file.changes.counted", file.name, "\(added)", "\(removed)"))
        }
        return parts.joined(separator: L.text("chat.memory.separator"))
    }
}
