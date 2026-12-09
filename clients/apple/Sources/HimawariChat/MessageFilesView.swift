import HimawariCore
import HimawariDesign
import SwiftUI

enum MessageFileStyle {
    static func icon(_ kind: OwnerFile.Kind) -> IconName {
        switch kind {
        case .document, .pdf, .other: .fileText
        case .data: .fileSpreadsheet
        case .image: .photo
        case .web: .world
        case .code: .code
        }
    }

    static func detail(_ file: MessageFile) -> String {
        let size = ByteCountFormatter.string(fromByteCount: Int64(file.sizeBytes), countStyle: .file)
        return file.playsInWebView ? L.format("chat.file.detail.play", size) : size
    }
}

struct MessageFilesView: View {
    let files: [MessageFile]
    let open: (_ file: MessageFile, _ group: [MessageFile]) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            ForEach(files) { file in
                #if os(iOS)
                if file.kind == .image || file.playsInWebView {
                    FilePreviewCard(file: file) { open(file, files) }
                        .accessibilityIdentifier("chat.file.\(file.fileId)")
                } else {
                    row(file)
                }
                #else
                row(file)
                #endif
            }
        }
    }

    private func row(_ file: MessageFile) -> some View {
        Button {
            open(file, files)
        } label: {
            HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                Icon(MessageFileStyle.icon(file.kind), size: DesignTokens.IconSize.listRow)
                    .foregroundStyle(Color.hmSun)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name)
                        .font(.body)
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Text(MessageFileStyle.detail(file))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .tint(Color.hmSun)
        .accessibilityLabel(Text("\(file.name), \(MessageFileStyle.detail(file))"))
        .accessibilityIdentifier("chat.file.\(file.fileId)")
    }
}
