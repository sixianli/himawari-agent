import HimawariCore
import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
#endif

@MainActor
@Observable
final class TimeReveal {
    var offset: CGFloat = 0 {
        didSet {
            #if DEBUG
            PulledAside.shared.farthest = max(PulledAside.shared.farthest, offset)
            #endif
        }
    }

    static func travel(labelWidth: CGFloat) -> CGFloat {
        labelWidth + DesignTokens.Chat.bubbleEdge
    }
}

#if DEBUG
@MainActor
@Observable
final class PulledAside {
    static let shared = PulledAside()
    static let enabled = UserDefaults.standard.bool(forKey: "himawari.chat.pulled")
    var farthest: CGFloat = 0
}

struct PulledAsideProbe: View {
    var body: some View {
        if PulledAside.enabled {
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier("chat.transcript.pulled")
                .accessibilityValue("\(Int(PulledAside.shared.farthest))")
        }
    }
}
#endif

extension EnvironmentValues {
    @Entry var timeRevealWidth: CGFloat = 0
}

struct SentTimeLabel: ViewModifier {
    let date: Date?
    @Environment(\.timeRevealWidth) private var width

    func body(content: Content) -> some View {
        content.overlay(alignment: .trailing) {
            if let date, width > 0 {
                Text(date.formatted(date: .omitted, time: .shortened))
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
                    .fixedSize()
                    .frame(width: width, alignment: .trailing)
                    .offset(x: TimeReveal.travel(labelWidth: width))
                    .accessibilityHidden(true)
            }
        }
    }
}

extension View {
    func sentTime(_ date: Date?) -> some View {
        modifier(SentTimeLabel(date: date))
    }
}

struct TimeRevealOffset: ViewModifier {
    let reveal: TimeReveal

    func body(content: Content) -> some View {
        content.offset(x: -reveal.offset)
    }
}

#if os(iOS)
@MainActor
protocol HoldsStillWhenPulled: UIView {}

struct TimeRevealGesture: UIGestureRecognizerRepresentable {
    let reveal: TimeReveal
    let travel: CGFloat
    let reduceMotion: Bool

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began, .changed:
            let pulled = max(0, -recognizer.translation(in: recognizer.view).x)
            reveal.offset = pulled <= travel ? pulled : travel + (pulled - travel) * 0.2
        default:
            withAnimation(reduceMotion ? nil : .spring(duration: 0.3)) { reveal.offset = 0 }
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let touched = touch.view else { return true }
            return !sequence(first: touched, next: \.superview).contains { $0 is HoldsStillWhenPulled }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return velocity.x < 0 && abs(velocity.x) > abs(velocity.y) * 1.5
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }
    }
}
#endif
