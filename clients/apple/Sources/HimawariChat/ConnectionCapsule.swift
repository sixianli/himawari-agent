import HimawariDesign
import SwiftUI

public struct ConnectionCapsule: View {
    let text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    public init(text: String) {
        self.text = text
    }

    public static var reconnecting: ConnectionCapsule { ConnectionCapsule(text: L.text("chat.reconnecting")) }

    public var body: some View {
        HStack(spacing: DesignTokens.Avatar.backgroundPillGap) {
            BreathingDot(moving: !reduceMotion && !stillFrames)
            Text(text)
                .foregroundStyle(Color.hmMuted)
        }
        .hmType(TypeToken(size: DesignTokens.Avatar.backgroundPillFontSize, weight: 400, lineHeight: nil, face: .system, tracking: 0))
        .padding(.horizontal, DesignTokens.Avatar.backgroundPillPaddingRight)
        .headerPill(.regular)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chat.connection")
        .headerPillHalo()
    }
}

extension View {
    func headerPill(_ glass: Glass) -> some View { modifier(HeaderPill(glass: glass)) }
    func headerPillHalo() -> some View { background { HeaderPillHalo() } }
}

extension DynamicTypeSize {
    fileprivate var headerPillShape: AnyShape {
        isAccessibilitySize
            ? AnyShape(RoundedRectangle(cornerRadius: DesignTokens.Avatar.backgroundPillRadius, style: .continuous))
            : AnyShape(Capsule())
    }
}

private struct HeaderPillHalo: View {
    private static let ring = DesignTokens.Chat.puckBannerGap
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        dynamicTypeSize.headerPillShape
            .fill(Color.hmBackground)
            .padding(-Self.ring / 2)
            .blur(radius: Self.ring / 4)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct HeaderPill: ViewModifier {
    let glass: Glass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var shape: AnyShape { dynamicTypeSize.headerPillShape }

    func body(content: Content) -> some View {
        content
            .padding(.vertical, dynamicTypeSize.isAccessibilitySize ? DesignTokens.Avatar.backgroundPillGap : 0)
            .frame(minHeight: DesignTokens.Avatar.backgroundPillHeight)
            .glassEffect(glass, in: shape)
            .contentShape(shape)
    }
}

private struct BreathingDot: View {
    let moving: Bool

    var body: some View {
        if moving {
            TimelineView(.looping) { context in
                dot.opacity(BreathingIcon.opacity(at: context.date))
            }
        } else {
            dot
        }
    }

    private var dot: some View {
        Circle()
            .fill(Color.hmMuted)
            .frame(width: DesignTokens.Chat.backgroundAlertDot, height: DesignTokens.Chat.backgroundAlertDot)
    }
}
