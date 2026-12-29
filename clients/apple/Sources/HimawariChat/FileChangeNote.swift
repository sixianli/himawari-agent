import HimawariCore
import HimawariDesign
import SwiftUI

struct NotedFiles: Identifiable, Equatable {
    let id: String
    let files: [MessageFile]
}

struct FileChangeNote: View {
    let message: ThreadMessage
    let changes: ChatFileChanges?
    let open: ((NotedFiles) -> Void)?
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Button {
            open?(NotedFiles(id: message.messageId, files: message.files))
        } label: {
            HStack(spacing: DesignTokens.ProcessRow.gap) {
                Icon(Self.icon(message.files), size: DesignTokens.IconSize.processRow)
                Text(line.placeOnOneLine)
                    .hmType(ProcessRowText.type)
                    .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                    .truncationMode(.middle)
                    .multilineTextAlignment(.leading)
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
            }
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
            .contentShape(Rectangle())
        }
        .disabled(open == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(line))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("chat.fileNote.\(message.messageId)")
        .task(id: changes != nil) { await changes?.loadUndone() }
    }

    private var line: String {
        Self.line(message.files) { changes?.undone($0) ?? false }
    }

    static func line(_ files: [MessageFile], undone: (MessageFile) -> Bool) -> String {
        let created = files.allSatisfy { $0.version == 1 }
        let said = files.count == 1
            ? L.format(created ? "chat.fileNote.created.one" : "chat.fileNote.changed.one", files[0].name)
            : L.format(created ? "chat.fileNote.created.many" : "chat.fileNote.changed.many", files.count)
        return files.allSatisfy(undone) ? L.format("chat.fileNote.undoneLine", said) : said
    }

    static func icon(_ files: [MessageFile]) -> IconName {
        files.count == 1 ? FileType.icon(forName: files[0].name, mimeType: files[0].mediaType) : .fileText
    }
}

struct NotedFilesPage: View {
    let noted: NotedFiles
    let changes: ChatFileChanges

    var body: some View {
        if noted.files.count == 1 {
            changes.notePage(noted.files[0])
        } else {
            GroupedPage(L.text("chat.fileNote.list")) {
                Section {
                    ForEach(noted.files) { file in
                        PageLink {
                            changes.notePage(file)
                        } label: {
                            row(file)
                        }
                        .accessibilityIdentifier("chat.fileNote.file.\(file.fileId)")
                    }
                }
            }
        }
    }

    private func row(_ file: MessageFile) -> some View {
        LabeledContent {
            if changes.undone(file) {
                Text(L.text("chat.fileNote.undone"))
                    .foregroundStyle(Color.hmMuted)
            }
        } label: {
            HStack(spacing: DesignTokens.Size.rowGap) {
                Icon(FileType.icon(forName: file.name, mimeType: file.mediaType), size: DesignTokens.IconSize.listRow)
                Text(file.name)
            }
            .foregroundStyle(Color.hmText)
        }
        .accessibilityElement(children: .combine)
    }
}
