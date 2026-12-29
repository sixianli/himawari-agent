#if os(iOS)
import HimawariDesign
import SwiftUI
import UIKit

@MainActor
enum TapTrail {
    static let pause: TimeInterval = 0.35
    private static let settle: TimeInterval = 0.6
    private static let reach: CGFloat = 26
    private static var last: (place: CGPoint, ended: TimeInterval)?
    private static var beganAt: TimeInterval = 0
    private(set) static var count = 0

    static func began(_ touch: UITouch) {
        guard touch.timestamp != beganAt else { return }
        beganAt = touch.timestamp
        let place = touch.location(in: nil)
        if let last, beganAt - last.ended < pause, hypot(place.x - last.place.x, place.y - last.place.y) < reach {
            count += 1
        } else {
            count = 1
        }
    }

    static func ended(_ touch: UITouch) {
        last = (touch.location(in: nil), touch.timestamp)
    }

    static var isPicking: Bool {
        count >= 2 && ProcessInfo.processInfo.systemUptime - beganAt < settle
    }
}

final class WordTapRecognizer: UIGestureRecognizer {
    var picked: () -> Void = {}
    var leaves: (UITouch) -> Bool = { _ in false }
    private static let drift: CGFloat = 10
    private static let longest: TimeInterval = 0.35
    private var start: (place: CGPoint, at: TimeInterval)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first, touches.count == 1, start == nil, !(touch.view is UIControl), !leaves(touch) else {
            state = .failed
            return
        }
        TapTrail.began(touch)
        if TapTrail.count >= 2 {
            KeyboardFold.shared.stay()
        } else {
            KeyboardFold.shared.wait(TapTrail.pause)
        }
        start = (touch.location(in: nil), touch.timestamp)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first, let start else { return }
        let place = touch.location(in: nil)
        if hypot(place.x - start.place.x, place.y - start.place.y) > Self.drift { state = .failed }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        defer { state = .failed }
        guard let touch = touches.first, let start, touch.timestamp - start.at < Self.longest else { return }
        TapTrail.ended(touch)
        if TapTrail.count >= 2 { picked() }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
    }

    override func reset() {
        super.reset()
        start = nil
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}

struct WordTap: UIGestureRecognizerRepresentable {
    let picked: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> WordTapRecognizer {
        let tap = WordTapRecognizer()
        tap.cancelsTouchesInView = false
        tap.delaysTouchesEnded = false
        tap.delegate = context.coordinator
        tap.picked = picked
        return tap
    }

    func updateUIGestureRecognizer(_ recognizer: WordTapRecognizer, context: Context) {
        recognizer.picked = picked
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }
    }
}

@MainActor
enum PickedRange {
    static var kept: NSRange?
    static weak var picking: SelectableTextView.Coordinator?

    static func landed(_ touch: UITouch) {
        guard let picking, let view = picking.view, view.window != nil else { return }
        TapTrail.began(touch)
        guard TapTrail.count == 3 else { return }
        KeyboardFold.shared.stay()
        picking.pickParagraph(in: view)
    }

    static func scrolling() {
        picking?.menu?.dismissMenu()
    }

    static func rested() {
        picking?.showMenu()
    }
}

final class PickingTextView: UITextView, HoldsStillWhenPulled {
    private var words: NSTextStorage?

    static func make() -> PickingTextView {
        let words = NSTextStorage()
        let lines = CentredLines()
        let room = NSTextContainer(size: .zero)
        words.addLayoutManager(lines)
        lines.addTextContainer(room)
        let view = PickingTextView(frame: .zero, textContainer: room)
        view.words = words
        return view
    }
}

final class CentredLines: NSLayoutManager {
    override func drawGlyphs(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
        guard let text = textStorage, text.length > 0 else { return super.drawGlyphs(forGlyphRange: glyphsToShow, at: origin) }
        text.enumerateAttribute(.lineRaise, in: characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)) { raise, place, _ in
            let glyphs = NSIntersectionRange(glyphRange(forCharacterRange: place, actualCharacterRange: nil), glyphsToShow)
            super.drawGlyphs(forGlyphRange: glyphs, at: CGPoint(x: origin.x, y: origin.y - (raise as? CGFloat ?? 0)))
        }
    }
}
#endif
