import SwiftUI

public struct PickCircle: View {
    private let picked: Bool

    public init(picked: Bool) {
        self.picked = picked
    }

    public var body: some View {
        ZStack {
            if picked {
                Circle().fill(Color.hmText)
                Icon(.check, size: DesignTokens.Chat.attachRowIcon).foregroundStyle(Color.hmOnText)
            } else {
                Circle().strokeBorder(Color.hmMuted)
            }
        }
        .frame(width: DesignTokens.Chat.attachRecentCheck, height: DesignTokens.Chat.attachRecentCheck)
        .accessibilityHidden(true)
    }
}
