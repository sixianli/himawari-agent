import CoreGraphics
import HimawariCore
import HimawariDesign
import SwiftUI

struct LiftPlacement: Equatable {
    let bubbleTop: CGFloat
    let visibleHeight: CGFloat
    let menuTop: CGFloat
    let scrollStart: CGFloat

    static func place(bubble: CGRect, pressedY: CGFloat?, menuHeight: CGFloat, room: CGRect, gap: CGFloat, margin: CGFloat) -> LiftPlacement {
        let top = room.minY + margin
        let bottom = room.maxY - margin
        if bubble.height + gap + menuHeight <= bottom - top {
            let y = min(max(bubble.minY, top), bottom - menuHeight - gap - bubble.height)
            return LiftPlacement(bubbleTop: y, visibleHeight: bubble.height, menuTop: y + bubble.height + gap, scrollStart: 0)
        }
        let visible = max(0, bottom - top - gap - menuHeight)
        let start = min(max(0, (pressedY ?? 0) - visible / 3), max(0, bubble.height - visible))
        return LiftPlacement(bubbleTop: top, visibleHeight: visible, menuTop: top + visible + gap, scrollStart: start)
    }

    static func menuLeft(bubble: CGRect, trailing: Bool, menuWidth: CGFloat, room: CGRect, margin: CGFloat) -> CGFloat {
        let wanted = trailing ? bubble.maxX - menuWidth : bubble.minX
        return min(max(wanted, room.minX + margin), room.maxX - margin - menuWidth)
    }
}

#if os(iOS)
struct LiftedMessage: Identifiable {
    let id = UUID()
    let bubble: AnyView
    let frame: CGRect
    let pressedY: CGFloat?
    let trailing: Bool
    let actions: MessageMenuActions
}

extension EnvironmentValues {
    @Entry var liftMessage: (@MainActor (LiftedMessage) -> Void)? = nil
}

struct LiftsOnLongPress: ViewModifier {
    let actions: MessageMenuActions
    let bubble: AnyView
    let trailing: Bool
    @Environment(\.liftMessage) private var lift
    @State private var frame: CGRect = .zero

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame = $0 }
            .gesture(MessageLiftPress(lift: start))
            .accessibilityActions { MessageMenuItems(actions: actions) }
    }

    private func start() {
        guard let lift else { return }
        let pressed = PressedPoint.peek().map { $0.y - frame.minY }
        Haptics.shared.report(.messageLifted)
        lift(LiftedMessage(bubble: bubble, frame: frame, pressedY: pressed, trailing: trailing, actions: actions))
    }
}

struct MessageLiftPress: UIGestureRecognizerRepresentable {
    let lift: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        press.minimumPressDuration = DesignTokens.Chat.liftPressSeconds
        press.cancelsTouchesInView = false
        press.delegate = context.coordinator
        return press
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        if recognizer.state == .began { lift() }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            if Self.insideCode(touch.view) { return false }
            Haptics.shared.prepare(.messageLifted)
            return true
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            !(otherGestureRecognizer is UILongPressGestureRecognizer)
        }

        private static func insideCode(_ view: UIView?) -> Bool {
            var current = view
            while let view = current {
                if view is AnswerCodeView { return true }
                current = view.superview
            }
            return false
        }
    }
}

struct MessageLiftLayer: View {
    let lifted: LiftedMessage
    let dismiss: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var row = DesignTokens.Chat.liftMenuRow
    @ScaledMetric(relativeTo: .footnote) private var header = DesignTokens.Chat.liftMenuHeader
    @State private var position = ScrollPosition(point: .zero)
    @State private var shown = false

    var body: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()
                .onTapGesture(perform: dismiss)
                .accessibilityHidden(true)
            GeometryReader { proxy in
                let room = proxy.frame(in: .global)
                let menu = MessageLiftMenu(actions: lifted.actions, dismiss: dismiss)
                let place = LiftPlacement.place(bubble: lifted.frame, pressedY: lifted.pressedY, menuHeight: menuHeight, room: room, gap: DesignTokens.Chat.liftGap, margin: DesignTokens.Chat.liftMargin)
                let menuLeft = LiftPlacement.menuLeft(bubble: lifted.frame, trailing: lifted.trailing, menuWidth: DesignTokens.Chat.liftMenuWidth, room: room, margin: DesignTokens.Chat.liftMargin)
                ZStack(alignment: .topLeading) {
                    ScrollView(.vertical) {
                        lifted.bubble
                            .frame(width: lifted.frame.width, height: lifted.frame.height)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("chat.lift.bubble")
                    }
                    .scrollPosition($position)
                    .scrollIndicators(place.visibleHeight < lifted.frame.height ? .visible : .hidden)
                    .scrollDisabled(place.visibleHeight >= lifted.frame.height)
                    .frame(width: lifted.frame.width, height: place.visibleHeight)
                    .hmRaised(RoundedRectangle(cornerRadius: DesignTokens.Chat.bubbleRadius, style: .continuous), fill: Color.hmBubble, shadow: DesignTokens.Shadows.liftBig)
                    .accessibilityIdentifier("chat.lift.scroll")
                    .offset(x: lifted.frame.minX - room.minX, y: place.bubbleTop - room.minY)
                    .onAppear { position.scrollTo(y: place.scrollStart) }
                    menu
                        .scaleEffect(shown || reduceMotion ? 1 : 0.6, anchor: lifted.trailing ? .topTrailing : .topLeading)
                        .opacity(shown ? 1 : 0)
                        .offset(x: menuLeft - room.minX, y: place.menuTop - room.minY)
                }
            }
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, dismiss)
        .onAppear {
            withAnimation(reduceMotion ? nil : .spring(duration: 0.3)) { shown = true }
        }
    }

    private var menuHeight: CGFloat {
        CGFloat(lifted.actions.entries.count) * row + (lifted.actions.sentAt == nil ? 0 : header)
    }
}

private struct MessageLiftMenu: View {
    let actions: MessageMenuActions
    let dismiss: () -> Void
    @ScaledMetric(relativeTo: .body) private var row = DesignTokens.Chat.liftMenuRow
    @ScaledMetric(relativeTo: .footnote) private var header = DesignTokens.Chat.liftMenuHeader

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let sentAt = actions.sentAt {
                Text(BubbleTime.label(sentAt, now: Date()))
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .frame(maxWidth: .infinity, minHeight: header, alignment: .leading)
                    .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
                    .accessibilityAddTraits(.isHeader)
            }
            ForEach(Array(actions.entries.enumerated()), id: \.element.id) { index, entry in
                if index > 0 || actions.sentAt != nil {
                    Divider().overlay(Color.hmSeparator)
                }
                Button {
                    dismiss()
                    entry.run()
                } label: {
                    HStack(spacing: DesignTokens.Chat.liftIconGap) {
                        Image(systemName: entry.glyph.rawValue)
                            .font(.body)
                            .frame(minWidth: DesignTokens.IconSize.listRow)
                            .accessibilityHidden(true)
                        Text(entry.title)
                            .font(.body)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Color.hmText)
                }
                .buttonStyle(MessageLiftRowStyle(row: row))
                .accessibilityLabel(Text(entry.title))
            }
        }
        .frame(width: DesignTokens.Chat.liftMenuWidth)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.liftMenuRadius, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.lift.menu")
    }
}

private struct MessageLiftRowStyle: ButtonStyle {
    let row: CGFloat

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(maxWidth: .infinity, minHeight: row, alignment: .leading)
            .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Color.hmFill : Color.clear)
    }
}
#endif
