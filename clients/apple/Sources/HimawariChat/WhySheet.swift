import HimawariCore
import HimawariDesign
import SwiftUI

struct ShownWhy: Identifiable, Equatable {
    let message: ThreadMessage
    let spoken: Bool

    var id: String { message.messageId }
}

struct WhySheet: View {
    let explanation: AnyView?
    let recalled: [RecalledConversationItem]
    let jump: (String) -> Void
    let close: @MainActor @Sendable () -> Void

    var body: some View {
        NavigationStack {
            WhyPage(explanation: explanation, recalled: recalled, jump: jump, close: close)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SystemCloseButton(action: close)
                    }
                }
        }
    }
}

struct WhyPage: View {
    let explanation: AnyView?
    let recalled: [RecalledConversationItem]
    let jump: (String) -> Void
    let close: @MainActor @Sendable () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap * 2) {
                if let explanation {
                    explanation
                        .environment(\.collapseExplanation, close)
                }
                if !recalled.isEmpty {
                    RecalledConversationsCard(items: recalled, jump: jump)
                }
            }
            .padding(.horizontal, DesignTokens.Size.pagePaddingX)
            .padding(.bottom, DesignTokens.Chat.answerBlockGap * 2)
        }
        .background(Color.hmBackground)
        .notedTitle(L.text("chat.menu.why"))
    }
}
