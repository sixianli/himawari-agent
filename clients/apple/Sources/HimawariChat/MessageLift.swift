import CoreGraphics
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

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

    func startTop(of bubble: CGRect) -> CGFloat {
        bubble.minY + scrollStart
    }

    static func menuLeft(bubble: CGRect, trailing: Bool, menuWidth: CGFloat, room: CGRect, margin: CGFloat) -> CGFloat {
        let wanted = trailing ? bubble.maxX - menuWidth : bubble.minX
        return min(max(wanted, room.minX + margin), room.maxX - margin - menuWidth)
    }
}

enum LiftPress {
    static func scale(of size: CGSize, shrink: CGFloat) -> CGFloat {
        let longest = max(size.width, size.height)
        guard longest > shrink else { return 1 }
        return 1 - shrink / longest
    }

    static func isBeside(_ bubble: CGRect, _ touch: CGPoint) -> Bool {
        touch.x < bubble.minX || touch.x > bubble.maxX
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
    var radius: CGFloat = DesignTokens.Chat.bubbleRadius
}

extension EnvironmentValues {
    @Entry var liftBoard: LiftBoard? = nil
}

@MainActor
@Observable
final class LiftBoard {
    private(set) var lifted: LiftedMessage?
    private(set) var raised = false

    func ready(_ message: LiftedMessage) {
        guard !raised else { return }
        lifted = message
    }

    func raise(at frame: CGRect, _ message: () -> LiftedMessage) {
        guard !raised else { return }
        #if DEBUG
        LiftTiming.shared.raised(ready: lifted?.frame == frame)
        #endif
        if lifted?.frame != frame { lifted = message() }
        raised = true
    }

    func drop() {
        guard !raised, lifted != nil else { return }
        lifted = nil
    }

    func close() {
        raised = false
        lifted = nil
    }
}

struct MessageLiftHost: View {
    let board: LiftBoard
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let lifted = board.lifted {
                MessageLiftLayer(lifted: lifted, raised: board.raised) {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.liftCloseSeconds)) { board.close() }
                }
                .id(lifted.id)
                .transition(.asymmetric(insertion: .identity, removal: .opacity))
            }
        }
    }
}

struct LiftsOnLongPress: ViewModifier {
    let actions: MessageMenuActions
    let bubble: AnyView
    let trailing: Bool
    @Environment(\.liftBoard) private var board
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var frame: CGRect = .zero
    @State private var size: CGSize = .zero
    @State private var pressing = false

    private var pressAnimation: Animation {
        guard pressing else { return .easeOut(duration: DesignTokens.Chat.liftCloseSeconds) }
        return .easeOut(duration: DesignTokens.Chat.liftPressSeconds - DesignTokens.Chat.liftPressDelay).delay(DesignTokens.Chat.liftPressDelay)
    }

    func body(content: Content) -> some View {
        content
            .scaleEffect(pressing && !reduceMotion ? LiftPress.scale(of: size, shrink: DesignTokens.Chat.liftPressShrink) : 1)
            .animation(pressAnimation, value: pressing)
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame = $0 }
            .gesture(MessageLiftPress(isBesideTheBubble: isBesideTheBubble, bubble: { frame }, pressing: press, ready: ready, lift: lift))
    }

    private func isBesideTheBubble(_ touch: CGPoint) -> Bool {
        LiftPress.isBeside(frame, touch)
    }

    private func press(_ down: Bool) {
        pressing = down
        if !down { board?.drop() }
    }

    private func ready() {
        board?.ready(message())
    }

    private func lift() {
        guard let board else { return }
        #if DEBUG
        LiftTiming.shared.pressed()
        #endif
        Haptics.shared.report(.messageLifted)
        board.raise(at: frame, message)
    }

    private func message() -> LiftedMessage {
        let pressed = PressedPoint.peek().map { $0.y - frame.minY }
        return LiftedMessage(bubble: bubble, frame: frame, pressedY: pressed, trailing: trailing, actions: actions)
    }
}

final class LiftPressRecognizer: UILongPressGestureRecognizer {
    var pressing: (Bool) -> Void = { _ in }
    var ready: () -> Void = {}
    private(set) static var lifting = false
    private var held = false
    private var readying: Task<Void, Never>?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard !held, state != .failed else { return }
        held = true
        pressing(true)
        readying = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Double(DesignTokens.Chat.liftReadySeconds)))
            guard !Task.isCancelled else { return }
            self?.ready()
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard held, state == .failed else { return }
        letGo()
        #if DEBUG
        LiftTiming.shared.movedAway()
        #endif
    }

    override func reset() {
        super.reset()
        Self.lifting = false
        if held { letGo() }
    }

    override var state: UIGestureRecognizer.State {
        didSet { if state == .began { Self.lifting = true } }
    }

    private func letGo() {
        held = false
        readying?.cancel()
        readying = nil
        pressing(false)
    }
}

struct MessageLiftPress: UIGestureRecognizerRepresentable {
    let isBesideTheBubble: (CGPoint) -> Bool
    let bubble: () -> CGRect
    let pressing: (Bool) -> Void
    let ready: () -> Void
    let lift: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> LiftPressRecognizer {
        let press = LiftPressRecognizer()
        press.pressing = pressing
        press.ready = ready
        press.minimumPressDuration = DesignTokens.Chat.liftPressSeconds
        press.cancelsTouchesInView = false
        press.delegate = context.coordinator
        context.coordinator.isBesideTheBubble = isBesideTheBubble
        context.coordinator.bubble = bubble
        return press
    }

    func updateUIGestureRecognizer(_ recognizer: LiftPressRecognizer, context: Context) {
        context.coordinator.isBesideTheBubble = isBesideTheBubble
        context.coordinator.bubble = bubble
        recognizer.pressing = pressing
        recognizer.ready = ready
    }

    func handleUIGestureRecognizerAction(_ recognizer: LiftPressRecognizer, context: Context) {
        if recognizer.state == .began { lift() }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var isBesideTheBubble: (CGPoint) -> Bool = { _ in false }
        var bubble: () -> CGRect = { .zero }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            let ownPress = Self.hasItsOwnPress(touch.view)
            let beside = isBesideTheBubble(touch.location(in: nil))
            #if DEBUG
            LiftTiming.shared.touched(touch, beside: beside, ownPress: ownPress, bubble: bubble())
            #endif
            if ownPress || beside { return false }
            Haptics.shared.prepare(.messageLifted)
            return true
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            !(otherGestureRecognizer is UILongPressGestureRecognizer)
        }

        private static func hasItsOwnPress(_ view: UIView?) -> Bool {
            var current = view
            while let view = current {
                if view is AnswerCodeView || view is PickingTextView || (view as? AnswerDrawingView)?.keepsPresses == true { return true }
                current = view.superview
            }
            return false
        }
    }
}

struct MessageLiftLayer: View {
    let lifted: LiftedMessage
    let raised: Bool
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
                .opacity(shown ? 1 : 0)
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
                            .chatTextSetting()
                            .frame(width: lifted.frame.width, height: lifted.frame.height)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("chat.lift.bubble")
                    }
                    .scrollPosition($position)
                    .scrollIndicators(place.visibleHeight < lifted.frame.height ? .visible : .hidden)
                    .scrollDisabled(place.visibleHeight >= lifted.frame.height)
                    .frame(width: lifted.frame.width, height: place.visibleHeight)
                    .hmRaised(RoundedRectangle(cornerRadius: lifted.radius, style: .continuous), fill: Color.hmBubble, shadow: DesignTokens.Shadows.liftBig)
                    .accessibilityIdentifier("chat.lift.scroll")
                    .scaleEffect(shown || reduceMotion ? 1 : LiftPress.scale(of: lifted.frame.size, shrink: DesignTokens.Chat.liftPressShrink))
                    .offset(x: lifted.frame.minX - room.minX, y: (shown || reduceMotion ? place.bubbleTop : place.startTop(of: lifted.frame)) - room.minY)
                    .opacity(raised ? 1 : 0)
                    .onAppear { position.scrollTo(y: place.scrollStart) }
                    menu
                        .scaleEffect(shown || reduceMotion ? 1 : 0.6, anchor: lifted.trailing ? .topTrailing : .topLeading)
                        .opacity(shown ? 1 : 0)
                        .offset(x: menuLeft - room.minX, y: place.menuTop - room.minY)
                }
            }
        }
        .allowsHitTesting(raised)
        .accessibilityHidden(!raised)
        .accessibilityAddTraits(raised ? .isModal : [])
        .accessibilityAction(.escape, dismiss)
        .onChange(of: raised, initial: true) {
            guard raised else { return }
            withAnimation(reduceMotion ? nil : .spring(duration: DesignTokens.Chat.liftOpenSeconds, bounce: 0.15)) { shown = true }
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
                        entry.glyph.symbol
                            .font(.body)
                            .frame(minWidth: DesignTokens.IconSize.listRow)
                            .accessibilityHidden(true)
                        Text(entry.title)
                            .font(.body)
                            .lineLimit(entry.oneLine ? 1 : nil)
                            .truncationMode(.tail)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(entry.destructive ? Color.hmDangerOnGlass : Color.hmText)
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
#endif

struct MessageLiftRowStyle: ButtonStyle {
    let row: CGFloat

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(maxWidth: .infinity, minHeight: row, alignment: .leading)
            .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Color.hmFill : Color.clear)
    }
}
