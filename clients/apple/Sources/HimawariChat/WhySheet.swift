import HimawariCore
import HimawariDesign
import SwiftUI

struct ShownWhy: Identifiable {
    let message: ThreadMessage
    let spoken: Bool

    var id: String { message.messageId }
}

struct WhySheet: View {
    let explanation: AnyView?
    let recalled: [RecalledConversationItem]
    let jump: ((String) -> Void)?
    let close: @MainActor @Sendable () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap * 2) {
                    if let explanation {
                        explanation
                            .environment(\.collapseExplanation, close)
                    }
                    if !recalled.isEmpty {
                        RecalledConversationsCard(items: shownRecalled, jump: jump ?? { _ in })
                    }
                }
                .padding(.horizontal, DesignTokens.Size.pagePaddingX)
                .padding(.bottom, DesignTokens.Chat.answerBlockGap * 2)
            }
            .background(Color.hmBackground)
            .navigationTitle(L.text("chat.menu.why"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(action: close) { Icon(.x, size: DesignTokens.IconSize.glassButton) }
                        .accessibilityLabel(Text(L.text("process.sheet.close")))
                }
            }
        }
    }

    private var shownRecalled: [RecalledConversationItem] {
        jump == nil ? recalled.map { RecalledConversationItem(conversation: $0.conversation, messageId: nil) } : recalled
    }
}
