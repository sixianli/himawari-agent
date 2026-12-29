#if os(iOS)
import HimawariCore
import HimawariDesign
import SwiftUI
import UIKit

struct SwipesToReply: ViewModifier {
    let reply: (() -> Void)?
    @State private var pull: CGFloat = 0
    @State private var finger: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let need = DesignTokens.Chat.swipeReplyNeed
    private static let slack = DesignTokens.Chat.swipeReplySlack
    private static let give = DesignTokens.Chat.swipeReplyGive

    static func travel(_ pulled: CGFloat) -> CGFloat {
        let free = need + slack
        return pulled <= free ? max(0, pulled) : free + (pulled - free) * give
    }

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .topLeading) {
                if pull > 0 { arrow }
            }
            .offset(x: Self.travel(pull))
            .gesture(SwipeToReplyGesture(enabled: reply != nil, moved: move, letGo: letGo))
    }

    private var arrow: some View {
        let side = DesignTokens.Chat.swipeReplyArrow
        let ready = pull >= Self.need
        return MenuGlyph.reply.symbol
            .font(.footnote.weight(.semibold))
            .foregroundStyle(ready ? Color.hmBackground : Color.hmMuted)
            .frame(width: side, height: side)
            .background(ready ? Color.hmText : Color.hmFill, in: Circle())
            .opacity(min(1, pull / Self.need))
            .offset(x: -side - DesignTokens.Chat.replyQuoteGap, y: finger - side / 2)
            .accessibilityHidden(true)
    }

    private func move(_ pulled: CGFloat, _ y: CGFloat) {
        if pull == 0 { finger = y }
        let pulled = max(0, pulled)
        if (pulled >= Self.need) != (pull >= Self.need), pulled >= Self.need { Haptics.shared.report(.replyReady) }
        pull = pulled
    }

    private func letGo(_ finished: Bool) {
        let replies = finished && pull >= Self.need
        withAnimation(reduceMotion ? nil : .spring(duration: 0.3)) { pull = 0 }
        if replies { reply?() }
    }
}

extension View {
    func swipesToReply(_ reply: (() -> Void)?) -> some View {
        modifier(SwipesToReply(reply: reply))
    }
}

struct SwipeToReplyGesture: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let moved: (_ pulled: CGFloat, _ y: CGFloat) -> Void
    let letGo: (_ finished: Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        context.coordinator.enabled = enabled
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        context.coordinator.enabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began, .changed:
            moved(recognizer.translation(in: nil).x, context.converter.localLocation.y)
        case .ended:
            letGo(true)
        default:
            letGo(false)
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var enabled = false

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled else { return false }
            guard let touched = touch.view else { return true }
            return !sequence(first: touched, next: \.superview).contains { $0 is HoldsStillWhenPulled }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard enabled, !LiftPressRecognizer.lifting, let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: nil)
            return velocity.x > 0 && abs(velocity.x) > abs(velocity.y) * 1.5
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }
    }
}
#endif
