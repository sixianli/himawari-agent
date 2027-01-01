import OSLog
import SwiftUI

#if os(iOS)
import UIKit

@MainActor
final class KeyboardKeepZones {
    static let shared = KeyboardKeepZones()
    private var zones: [UUID: CGRect] = [:]

    func set(_ id: UUID, _ frame: CGRect?) {
        zones[id] = frame
    }

    func contains(_ point: CGPoint) -> Bool {
        zones.values.contains { $0.contains(point) }
    }
}

@MainActor
public final class KeyboardFold {
    public static let shared = KeyboardFold()
    private enum Turn {
        case now, after(TimeInterval), never
    }

    public var landed: (@MainActor (UITouch) -> Void)?
    private var turn = Turn.now
    private var waiting: Task<Void, Never>?

    public func wait(_ seconds: TimeInterval) {
        turn = .after(seconds)
    }

    public func stay() {
        turn = .never
        waiting?.cancel()
        waiting = nil
    }

    func touched(_ touch: UITouch) {
        turn = .now
        landed?(touch)
    }

    func fold(_ view: UIView?) {
        waiting?.cancel()
        waiting = nil
        switch turn {
        case .now:
            view?.endEditing(true)
        case .never:
            return
        case let .after(seconds):
            waiting = Task { [weak view] in
                try? await Task.sleep(for: .seconds(seconds))
                guard !Task.isCancelled else { return }
                view?.endEditing(true)
            }
        }
    }
}

final class OutsideTapRecognizer: UITapGestureRecognizer, UIGestureRecognizerDelegate {
    static func make() -> OutsideTapRecognizer {
        let recognizer = OutsideTapRecognizer(target: nil, action: nil)
        recognizer.addTarget(recognizer, action: #selector(dismiss))
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesBegan = false
        recognizer.delaysTouchesEnded = false
        recognizer.delegate = recognizer
        return recognizer
    }

    private static let log = Logger(subsystem: "win.siyi.himawari.app", category: "tap-probe")
    private var rivals: [UIGestureRecognizer] = []

    private func note(_ moment: String, _ touch: UITouch) {
        var names: [String] = []
        var current = touch.view
        while let here = current, names.count < 7 {
            names.append(String(String(describing: type(of: here)).prefix(50)))
            current = here.superview
        }
        let chain = names.joined(separator: " < ")
        rivals = touch.gestureRecognizers ?? []
        Self.log.notice("TAP_PROBE touch \(moment, privacy: .public) at=\(String(describing: touch.location(in: nil)), privacy: .public) phase=\(touch.phase.rawValue, privacy: .public) view=\(chain, privacy: .public)")
        states(moment)
    }

    private func states(_ moment: String) {
        let all = rivals.map { (rival: UIGestureRecognizer) -> String in
            let owner = rival.view.map { String(String(describing: type(of: $0)).prefix(30)) } ?? "-"
            return "\(String(describing: type(of: rival)).prefix(60))=\(rival.state.rawValue)/\(rival.isEnabled ? 1 : 0)@\(owner)"
        }.joined(separator: " | ")
        Self.log.notice("TAP_PROBE rivals \(moment, privacy: .public) \(all, privacy: .public)")
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        if let touch = touches.first { note("began", touch) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        if let touch = touches.first { note("ended", touch) }
        super.touchesEnded(touches, with: event)
        states("ended-after")
        DispatchQueue.main.async { self.states("next-turn") }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        if let touch = touches.first { note("cancelled", touch) }
        super.touchesCancelled(touches, with: event)
    }

    @objc private func dismiss() {
        KeyboardFold.shared.fold(view)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let window = view else { return false }
        if KeyboardKeepZones.shared.contains(touch.location(in: window)) { return false }
        var current = touch.view
        while let candidate = current {
            if candidate is UITextView || candidate is UITextField { return false }
            current = candidate.superview
        }
        KeyboardFold.shared.touched(touch)
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }
}

private final class RecognizerHost: UIView {
    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard let window, !(window.gestureRecognizers ?? []).contains(where: { $0 is OutsideTapRecognizer }) else { return }
        window.addGestureRecognizer(OutsideTapRecognizer.make())
    }
}

private struct RecognizerInstaller: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
        let view = RecognizerHost()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

private struct KeepsKeyboard: ViewModifier {
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { KeyboardKeepZones.shared.set(id, $0) }
            .onDisappear { KeyboardKeepZones.shared.set(id, nil) }
    }
}
#endif

extension View {
    public func dismissesKeyboardOnOutsideTap() -> some View {
        #if os(iOS)
        background(RecognizerInstaller().allowsHitTesting(false))
        #else
        self
        #endif
    }

    public func keepsKeyboardOnTap() -> some View {
        #if os(iOS)
        modifier(KeepsKeyboard())
        #else
        self
        #endif
    }

    public func onKeyboardChange(_ action: @escaping (_ up: Bool, _ seconds: Double) -> Void) -> some View {
        #if os(iOS)
        onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
                  let screen = note.object as? UIScreen
            else { return }
            let seconds = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
            action(end.minY < screen.bounds.maxY, seconds)
        }
        #else
        self
        #endif
    }
}
