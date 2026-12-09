import HimawariCore
import HimawariDesign
import SwiftUI

struct RecalledConversationItem: Equatable, Identifiable {
    let conversation: RecalledConversation
    let messageId: String?

    var id: String { conversation.id }
}

struct RecalledConversationsCard: View {
    let items: [RecalledConversationItem]
    var jump: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap / 2) {
            Text(L.text("chat.why.conversations"))
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
                .accessibilityAddTraits(.isHeader)
            ForEach(items) { item in
                if let messageId = item.messageId {
                    Button { jump(messageId) } label: { row(item.conversation, opens: true) }
                        .buttonStyle(.pressable)
                        .accessibilityHint(Text(L.text("chat.why.conversations.open")))
                } else {
                    row(item.conversation, opens: false)
                }
            }
        }
        .padding(DesignTokens.Options.paddingHorizontal)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.hmFillStrong, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.whyCardRadius, style: .continuous))
    }

    private func row(_ conversation: RecalledConversation, opens: Bool) -> some View {
        HStack(alignment: .center, spacing: DesignTokens.Chat.listMarkerGap) {
            VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap / 4) {
                Text(Self.day(conversation.day))
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                if !conversation.preview.isEmpty {
                    Text(conversation.preview)
                        .font(.subheadline)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                }
                ForEach(Array(conversation.files.enumerated()), id: \.offset) { _, file in
                    Label {
                        Text(file.name).lineLimit(1).truncationMode(.middle)
                    } icon: {
                        Icon(file.isImage ? .photo : file.isPlace ? .mapPin : FileType.icon(forName: file.name), size: DesignTokens.Chat.attachRowIcon)
                    }
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens {
                Icon(.chevronRight, size: DesignTokens.Chat.attachRowIcon)
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: opens ? DesignTokens.Size.minTapTarget : nil)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    static func day(_ day: String) -> String {
        guard let date = try? Date(day, strategy: Date.ISO8601FormatStyle().year().month().day()) else { return day }
        var style = Date.FormatStyle(date: .abbreviated, time: .omitted)
        style.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        return date.formatted(style)
    }
}
