import SwiftUI

public struct DotButtonStyle: ButtonStyle {
    public enum Look: Sendable {
        case line
        case soft
        case solid
    }

    private let look: Look
    private let dot: CGFloat
    private let target: CGFloat
    private let inset: CGFloat
    private let alignment: Alignment
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(look: Look, dot: CGFloat, target: CGFloat, inset: CGFloat = 0, alignment: Alignment = .center) {
        self.look = look
        self.dot = dot
        self.target = target
        self.inset = inset
        self.alignment = alignment
    }

    public func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed
        configuration.label
            .dynamicTypeSize(.large)
            .foregroundStyle(look == .solid ? Color.hmOnText : Color.hmText)
            .frame(width: dot, height: dot)
            .background(fill(pressed: pressed), in: Circle())
            .opacity(enabled ? 1 : DesignTokens.Options.staleOpacity)
            .scaleEffect(pressed && !reduceMotion ? DesignTokens.Chat.inputPressedScale : 1)
            .animation(.easeOut(duration: DesignTokens.Chat.composerSwapSeconds), value: pressed)
            .padding(inset)
            .frame(width: target, height: target, alignment: alignment)
            .contentShape(Rectangle())
    }

    private func fill(pressed: Bool) -> Color {
        switch look {
        case .line: pressed ? .hmFill : .clear
        case .soft: pressed ? .hmFillStrong : .hmFill
        case .solid: .hmText.opacity(pressed ? DesignTokens.Chat.inputPressedOpacity : 1)
        }
    }
}
