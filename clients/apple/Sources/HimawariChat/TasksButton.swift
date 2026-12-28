import HimawariDesign
import SwiftUI

#if os(iOS)
struct TasksButton: View {
    static let top: CGFloat = 10
    static let trailing: CGFloat = 16
    static let badgeOut: CGFloat = 5
    static let largestBadge = DynamicTypeSize.accessibility1

    let waiting: Int
    let open: () -> Void

    var body: some View {
        GlassCircleButton(Text(waiting > 0 ? L.format("tasks.door.waiting", waiting) : L.text("tasks.door")), size: DesignTokens.Size.minTapTarget, action: open) {
            Icon(.listCheck, size: DesignTokens.IconSize.glassButton)
        }
        .background { CircleHalo(inner: DesignTokens.Size.minTapTarget / 2, outer: DesignTokens.Size.minTapTarget / 2 + DesignTokens.Chat.edgeHaloRing) }
        .overlay(alignment: .topTrailing) {
            if waiting > 0 { badge }
        }
        .accessibilityIdentifier("chat.tasks")
    }

    private var badge: some View {
        Text(waiting, format: .number)
            .hmType(DesignTokens.TypeScale.badge)
            .monospacedDigit()
            .dynamicTypeSize(...Self.largestBadge)
            .foregroundStyle(Color.hmBackground)
            .padding(.horizontal, Self.badgeOut)
            .frame(minWidth: DesignTokens.Size.badge, minHeight: DesignTokens.Size.badge)
            .background(Color.hmDanger, in: Capsule())
            .offset(x: Self.badgeOut, y: -Self.badgeOut)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
#endif
