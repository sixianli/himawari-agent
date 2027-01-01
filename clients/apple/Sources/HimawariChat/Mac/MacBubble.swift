#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacBubbleActions: ViewModifier {
    let menu: MessageMenuActions?
    let trailing: Bool
    @State private var overBubble = false
    @State private var overBar = false
    @State private var shown = false
    @Environment(\.chatHoverShown) private var alwaysShown
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let onBar = ["copy", "reply", "steps"]
    private static let grace = Duration.milliseconds(120)

    func body(content: Content) -> some View {
        if let menu {
            content
                .onHover { overBubble = $0 }
                .contextMenu { MessageMenuItems(entries: menu.entries) }
                .accessibilityActions { MessageMenuItems(entries: menu.entries) }
                .overlay(alignment: trailing ? .bottomTrailing : .bottomLeading) {
                    if shown || alwaysShown {
                        bar(menu)
                            .fixedSize()
                            .alignmentGuide(.bottom) { $0[.top] - DesignTokens.Mac.hoverGap }
                            .onHover { overBar = $0 }
                            .transition(reduceMotion ? .identity : .opacity)
                    }
                }
                .task(id: overBubble || overBar) {
                    let wanted = overBubble || overBar
                    if !wanted { try? await Task.sleep(for: Self.grace) }
                    guard !Task.isCancelled, shown != wanted else { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.composerSwapSeconds)) { shown = wanted }
                }
        } else {
            content
        }
    }

    private func bar(_ menu: MessageMenuActions) -> some View {
        HStack(spacing: DesignTokens.Mac.hoverGap) {
            ForEach(Self.onBar.compactMap { id in menu.entries.first { $0.id == id } }) { entry in
                Button(entry.title, action: entry.run)
                    .buttonStyle(HoverBarButtonStyle())
                    .accessibilityIdentifier("chat.hover.\(entry.id)")
            }
        }
        .hmType(DesignTokens.TypeScale.macChip)
        .padding(DesignTokens.Mac.hoverGap)
        .background(Color.hmPageCard, in: .rect(cornerRadius: DesignTokens.Mac.hoverRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Mac.hoverRadius, style: .continuous)
                .strokeBorder(Color.hmSeparator)
        }
        .accessibilityHidden(true)
    }
}

private struct HoverBarButtonStyle: ButtonStyle {
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(hovering ? Color.hmText : Color.hmMuted)
            .padding(.horizontal, DesignTokens.Mac.hoverPaddingX)
            .padding(.vertical, DesignTokens.Mac.hoverPaddingY)
            .background(
                configuration.isPressed ? Color.hmFillStrong : hovering ? Color.hmFill : .clear,
                in: .rect(cornerRadius: DesignTokens.Mac.hoverRadius - DesignTokens.Mac.hoverGap, style: .continuous)
            )
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

struct RaisedWhileHovered: ViewModifier {
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .onHover { hovering = $0 }
            .zIndex(hovering ? 1 : 0)
    }
}

struct StepsLine: View {
    let steps: [StepMark]
    let open: () -> Void

    private static let most = 6

    var body: some View {
        Button(action: open) {
            ViewThatFits(in: .horizontal) {
                ForEach(Array(stride(from: min(steps.count, Self.most), through: 1, by: -1)), id: \.self) { count in
                    marks(count)
                }
            }
        }
        .buttonStyle(StepsLineStyle())
        .accessibilityLabel(Text(L.format("process.didThings", steps.count)))
        .accessibilityHint(Text(L.text("process.expand")))
        .accessibilityIdentifier("chat.steps")
    }

    private func marks(_ count: Int) -> some View {
        HStack(spacing: DesignTokens.Mac.stepLineGap) {
            ForEach(steps.prefix(count)) { step in
                HStack(spacing: DesignTokens.Mac.stepLinePaddingY) {
                    StepIcon(ProcessRowView.icon(step.icon), app: step.app, size: DesignTokens.IconSize.taskMark)
                    Text(step.title)
                        .lineLimit(1)
                        .fixedSize(horizontal: count > 1, vertical: true)
                }
            }
            if steps.count > count {
                Text(verbatim: "+\(steps.count - count)")
                    .monospacedDigit()
                    .fixedSize()
            }
        }
        .hmType(DesignTokens.TypeScale.macChip)
    }
}

private struct StepsLineStyle: ButtonStyle {
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(hovering ? Color.hmText : Color.hmMuted)
            .padding(.horizontal, DesignTokens.Mac.stepLinePaddingX)
            .padding(.vertical, DesignTokens.Mac.stepLinePaddingY)
            .background(
                configuration.isPressed ? Color.hmFillStrong : hovering ? Color.hmFill : .clear,
                in: .rect(cornerRadius: DesignTokens.Mac.stepLineRadius, style: .continuous)
            )
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

extension EnvironmentValues {
    @Entry public var chatHoverShown = false
}
#endif
