import HimawariDesign
import SwiftUI

#if os(iOS)
struct TasksButton: View {
    static let badgeOut: CGFloat = 5
    static let largestBadge = DynamicTypeSize.accessibility1

    let waiting: Int
    let working: Int
    let open: () -> Void

    var body: some View {
        GlassCircleButton(Text(spoken), size: DesignTokens.Size.minTapTarget, action: open) {
            Icon(.listCheck, size: DesignTokens.IconSize.glassButton)
        }
        .overlay { if waiting == 0, working > 0 { WorkingRing() } }
        .overlay(alignment: .topTrailing) {
            if waiting > 0 {
                badge(waiting, on: .hmDanger)
            } else if working > 0 {
                badge(working, on: .hmText)
            }
        }
        .accessibilityIdentifier("chat.tasks")
    }

    private var spoken: String {
        if waiting > 0 { return L.format("tasks.door.waiting", waiting) }
        return working > 0 ? L.format("tasks.door.working", working) : L.text("tasks.door")
    }

    private func badge(_ count: Int, on color: Color) -> some View {
        Text(count, format: .number)
            .hmType(DesignTokens.TypeScale.badge)
            .monospacedDigit()
            .dynamicTypeSize(...Self.largestBadge)
            .foregroundStyle(Color.hmBackground)
            .padding(.horizontal, Self.badgeOut)
            .frame(minWidth: DesignTokens.Size.badge, minHeight: DesignTokens.Size.badge)
            .background(color, in: Capsule())
            .offset(x: Self.badgeOut, y: -Self.badgeOut)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct WorkingRing: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    var body: some View {
        Group {
            if reduceMotion || stillFrames {
                arc
            } else {
                TimelineView(.looping) { context in
                    arc.rotationEffect(.degrees(Self.turned(at: context.date) * 360))
                }
            }
        }
        .padding(-TasksLayout.ringOut)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private static func turned(at date: Date) -> Double {
        date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: TasksLayout.ringSeconds) / TasksLayout.ringSeconds
    }

    private var arc: some View {
        Circle()
            .trim(from: 0, to: TasksLayout.ringShare)
            .stroke(Color.hmText, style: StrokeStyle(lineWidth: TasksLayout.ringWidth, lineCap: .round))
    }
}
#endif
