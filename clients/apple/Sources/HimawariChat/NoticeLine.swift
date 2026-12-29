import HimawariCore
import HimawariDesign
import SwiftUI

struct NoticeLine: View {
    let text: String
    let open: (@MainActor () -> Void)?

    var body: some View {
        if let open {
            Button(action: open) {
                Text(text + L.text("chat.memory.dot") + L.text("chat.memory.view"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(text)
            .accessibilityHint(L.text("chat.memory.view"))
        } else {
            Text(text)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct MovedToMainLine: View {
    @Environment(\.chatOpensMain) private var open

    var body: some View {
        NoticeLine(text: L.text("chat.moved.to.main"), open: open)
            .accessibilityIdentifier("chat.moved.to.main")
    }
}

struct SkillNoticeLine: View {
    let notice: SkillNotice
    @Environment(\.chatOpensSkill) private var open

    var body: some View {
        NoticeLine(text: Self.summary(notice), open: action)
    }

    private var action: (@MainActor () -> Void)? {
        guard let open else { return nil }
        return { open(notice.name) }
    }

    static func summary(_ notice: SkillNotice) -> String {
        notice.version == 1
            ? L.format("chat.skill.saved", notice.title)
            : L.format("chat.skill.changed", notice.title, notice.version)
    }
}
