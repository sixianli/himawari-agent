import HimawariCore
import HimawariDesign
import SwiftUI

#if os(iOS)
struct LiftedAnswer: Identifiable {
    let id = UUID()
    let bubble: AnyView
    let size: CGSize
    let pressedY: CGFloat?
    let actions: MessageMenuActions
}

extension EnvironmentValues {
    @Entry var liftAnswer: (@MainActor (LiftedAnswer) -> Void)? = nil
    @Entry var liftRoom: CGFloat = 0
}

enum AnswerLiftFit {
    static func rows(_ actions: MessageMenuActions) -> Int {
        2 + (actions.reply == nil ? 0 : 1) + (actions.why == nil ? 0 : 1) + (actions.steps == nil ? 0 : 1) + (actions.sentAt == nil ? 0 : 1)
    }

    static func bubbleRoom(_ room: CGFloat, actions: MessageMenuActions) -> CGFloat {
        room - CGFloat(rows(actions)) * DesignTokens.Chat.liftMenuRow - DesignTokens.Chat.liftGap - 2 * DesignTokens.Chat.liftMargin
    }

    static func needsOwnLift(height: CGFloat, room: CGFloat, actions: MessageMenuActions) -> Bool {
        room > 0 && height > bubbleRoom(room, actions: actions)
    }
}

struct AnswerMenu: ViewModifier {
    let actions: MessageMenuActions
    let bubble: AnyView
    @Environment(\.liftAnswer) private var lift
    @Environment(\.liftRoom) private var room
    @State private var size: CGSize = .zero
    @ScaledMetric(relativeTo: .body) private var paddingY = DesignTokens.Chat.bubblePaddingY

    func body(content: Content) -> some View {
        let own = lift != nil && AnswerLiftFit.needsOwnLift(height: size.height, room: room, actions: actions)
        content
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
            .modifier(OwnLiftOrSystemMenu(own: own, actions: actions, lift: start))
    }

    private func start() {
        guard let lift else { return }
        let pressed = PressedPoint.peekAnswer().map { $0.point.y + paddingY }
        Haptics.shared.report(.messageLifted)
        lift(LiftedAnswer(bubble: bubble, size: size, pressedY: pressed, actions: actions))
    }
}

private struct OwnLiftOrSystemMenu: ViewModifier {
    let own: Bool
    let actions: MessageMenuActions
    let lift: () -> Void

    func body(content: Content) -> some View {
        if own {
            content
                .gesture(AnswerLiftPress(lift: lift))
                .accessibilityActions { MessageMenuItems(actions: actions) }
        } else {
            content
                .contextMenu { MessageMenuItems(actions: actions) }
        }
    }
}

struct AnswerLiftPress: UIGestureRecognizerRepresentable {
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
            Haptics.shared.prepare(.messageLifted)
            return true
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            !(otherGestureRecognizer is UILongPressGestureRecognizer)
        }
    }
}

struct AnswerLiftLayer: View {
    let lifted: LiftedAnswer
    let room: CGSize
    let dismiss: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position: ScrollPosition
    @State private var shown = false

    init(lifted: LiftedAnswer, room: CGSize, dismiss: @escaping () -> Void) {
        self.lifted = lifted
        self.room = room
        self.dismiss = dismiss
        let scale = DesignTokens.Chat.liftScale
        let visible = AnswerLiftFit.bubbleRoom(room.height, actions: lifted.actions)
        let start = max(0, min((lifted.pressedY ?? 0) * scale - visible / 3, lifted.size.height * scale - visible))
        _position = State(initialValue: ScrollPosition(point: CGPoint(x: 0, y: start)))
    }

    var body: some View {
        let scale = DesignTokens.Chat.liftScale
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()
                .onTapGesture(perform: dismiss)
                .accessibilityHidden(true)
            VStack(spacing: DesignTokens.Chat.liftGap) {
                ScrollView(.vertical) {
                    lifted.bubble
                        .frame(width: lifted.size.width, height: lifted.size.height)
                        .scaleEffect(scale, anchor: .topLeading)
                        .frame(width: lifted.size.width * scale, height: lifted.size.height * scale, alignment: .topLeading)
                        .hmRaised(RoundedRectangle(cornerRadius: DesignTokens.Chat.bubbleRadius * scale, style: .continuous), fill: Color.hmBubble, shadow: DesignTokens.Shadows.liftBig)
                        .frame(maxWidth: .infinity)
                        .background {
                            Color.clear
                                .contentShape(Rectangle())
                                .onTapGesture(perform: dismiss)
                                .accessibilityHidden(true)
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("chat.lift.bubble")
                }
                .scrollPosition($position)
                .scrollIndicators(.visible)
                .accessibilityIdentifier("chat.lift.scroll")
                AnswerLiftMenu(actions: lifted.actions, dismiss: dismiss)
            }
            .padding(DesignTokens.Chat.liftMargin)
            .scaleEffect(shown || reduceMotion ? 1 : 1 / DesignTokens.Chat.liftScale)
            .opacity(shown ? 1 : 0)
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, dismiss)
        .onAppear {
            withAnimation(reduceMotion ? nil : .spring(duration: 0.3)) { shown = true }
        }
    }
}

private struct AnswerLiftMenu: View {
    let actions: MessageMenuActions
    let dismiss: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            MessageMenuItems(actions: closing)
                .buttonStyle(AnswerLiftRowStyle())
                .labelStyle(AnswerLiftLabelStyle())
        }
        .frame(width: DesignTokens.Chat.liftMenuWidth)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.bubbleRadius, style: .continuous))
    }

    private var closing: MessageMenuActions {
        let dismiss = dismiss
        return MessageMenuActions(
            reply: actions.reply.map { reply in { dismiss(); reply() } },
            copy: { dismiss(); actions.copy() },
            select: { dismiss(); actions.select() },
            why: actions.why.map { why in { dismiss(); why() } },
            steps: actions.steps.map { steps in { dismiss(); steps() } },
            sentAt: actions.sentAt
        )
    }
}

private struct AnswerLiftRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Chat.liftMenuRow, alignment: .leading)
            .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Color.hmFill : Color.clear)
    }
}

private struct AnswerLiftLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack {
            configuration.title
                .foregroundStyle(Color.hmText)
            Spacer(minLength: DesignTokens.Chat.liftGap)
            configuration.icon
                .foregroundStyle(Color.hmText)
        }
    }
}
#endif
