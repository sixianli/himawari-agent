import HimawariCore
import HimawariDesign
import SwiftUI

struct OwedNoticeLine: View {
    let notices: [OwedNotice]
    @Environment(\.chatOpensOwed) private var open

    var body: some View {
        if let open {
            Button { open(notices.map(\.itemId)) } label: {
                line(Self.summary(notices) + L.text("chat.memory.dot") + L.text("chat.owed.view"))
                    .frame(minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Self.summary(notices))
            .accessibilityHint(L.text("chat.owed.view"))
            .accessibilityIdentifier("chat-owed-notice")
        } else {
            line(Self.summary(notices))
        }
    }

    private func line(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    static func summary(_ notices: [OwedNotice]) -> String {
        var missing: [String] = []
        for notice in notices where !missing.contains(notice.missing) { missing.append(notice.missing) }
        return L.format("chat.owed.recorded", missing.joined(separator: L.text("chat.owed.separator")))
    }
}
