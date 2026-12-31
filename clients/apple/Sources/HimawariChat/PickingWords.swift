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

final class PickedRect: UITextSelectionRect {
    private let place: CGRect
    private let first: Bool
    private let last: Bool

    init(_ place: CGRect, first: Bool, last: Bool) {
        self.place = place
        self.first = first
        self.last = last
        super.init()
    }

    override var rect: CGRect { place }
    override var writingDirection: NSWritingDirection { .leftToRight }
    override var containsStart: Bool { first }
    override var containsEnd: Bool { last }
    override var isVertical: Bool { false }
}

final class PickingTextView: UITextView, HoldsStillWhenPulled {
    var rows = WordRows.none
    var scrolled: () -> [Int: CGFloat] = { [:] }
    var leaves: (CGPoint) -> Bool = { _ in false }
    private static let caretWidth: CGFloat = 2
    private static let handleReach: CGFloat = 26
    private var words: NSTextStorage?

    static func make() -> PickingTextView {
        let words = NSTextStorage()
        let lines = UndrawnLines()
        let room = NSTextContainer(size: .zero)
        words.addLayoutManager(lines)
        lines.addTextContainer(room)
        let view = PickingTextView(frame: .zero, textContainer: room)
        view.words = words
        return view
    }

    func refresh() {
        for case let shown as UITextSelectionDisplayInteraction in interactions { shown.setNeedsSelectionUpdate() }
    }

    private func place(_ offset: Int) -> UITextPosition? {
        position(from: beginningOfDocument, offset: min(max(offset, 0), textStorage.length))
    }

    private func offset(of position: UITextPosition) -> Int {
        offset(from: beginningOfDocument, to: position)
    }

    override func closestPosition(to point: CGPoint) -> UITextPosition? {
        rows.boundary(at: point, scrolled: scrolled()).flatMap(place)
    }

    override func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        guard let found = rows.boundary(at: point, scrolled: scrolled()) else { return nil }
        return place(min(max(found, offset(of: range.start)), offset(of: range.end)))
    }

    override func characterRange(at point: CGPoint) -> UITextRange? {
        guard let found = rows.character(at: point, scrolled: scrolled()), let start = place(found), let end = place(found + 1) else { return nil }
        return textRange(from: start, to: end)
    }

    override func caretRect(for position: UITextPosition) -> CGRect {
        guard var caret = rows.caret(at: offset(of: position), scrolled: scrolled()) else { return .zero }
        caret.size.width = Self.caretWidth
        return caret
    }

    override func firstRect(for range: UITextRange) -> CGRect {
        rects(of: range).first ?? caretRect(for: range.start)
    }

    override func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
        let rects = rects(of: range)
        return rects.enumerated().map { PickedRect($0.element, first: $0.offset == 0, last: $0.offset == rects.count - 1) }
    }

    private func rects(of range: UITextRange) -> [CGRect] {
        let start = offset(of: range.start)
        return rows.rects(of: NSRange(location: start, length: offset(of: range.end) - start), scrolled: scrolled())
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard super.point(inside: point, with: event) else { return false }
        guard leaves(point) else { return true }
        guard let range = selectedTextRange, !range.isEmpty else { return false }
        return [range.start, range.end].contains { caretRect(for: $0).insetBy(dx: -Self.handleReach, dy: -Self.handleReach).contains(point) }
    }
}

final class UndrawnLines: NSLayoutManager {
    override func drawGlyphs(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {}
    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {}
}

struct OwnerPicking: ViewModifier {
    let text: String
    let selecting: Bool
    let quote: ((NSRange, String) -> Void)?
    let end: () -> Void

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(selecting)
            .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
                if selecting {
                    GeometryReader { proxy in
                        SelectableTextView(text: text, rows: TextRows.make(layouts, in: proxy, text: text), quote: quote, end: end)
                    }
                }
            }
    }
}

enum TextRows {
    private struct Glyph {
        let index: Text.Layout.CharacterIndex
        let left: CGFloat
        let right: CGFloat
    }

    static func make(_ layouts: Text.LayoutKey.Value, in proxy: GeometryProxy, text: String) -> WordRows {
        var lines: [(glyphs: [Glyph], top: CGFloat, bottom: CGFloat)] = []
        for placed in layouts {
            let origin = proxy[placed.origin]
            for line in placed.layout {
                var glyphs: [Glyph] = []
                for run in line {
                    for slice in run {
                        let rect = slice.typographicBounds.rect
                        let share = rect.width / CGFloat(max(slice.characterIndices.count, 1))
                        for (step, index) in slice.characterIndices.sorted().enumerated() {
                            let left = origin.x + rect.minX + share * CGFloat(step)
                            glyphs.append(Glyph(index: index, left: left, right: left + share))
                        }
                    }
                }
                let bounds = line.typographicBounds.rect
                lines.append((glyphs.sorted { $0.index < $1.index }, origin.y + bounds.minY, origin.y + bounds.maxY))
            }
        }
        return rows(lines, length: text.utf16.count, before: text.prefix { $0.isNewline }.utf16.count)
    }

    private static func rows(_ lines: [(glyphs: [Glyph], top: CGFloat, bottom: CGFloat)], length: Int, before: Int) -> WordRows {
        let drawn = lines.filter { !$0.glyphs.isEmpty }
        guard let first = drawn.first?.glyphs.first?.index else { return .none }
        let starts = drawn.map { before + first.distance(to: $0.glyphs[0].index) }
        let rows = drawn.enumerated().map { number, line -> WordRow in
            let start = starts[number]
            let next = number + 1 < drawn.count ? starts[number + 1] : length
            var lefts: [CGFloat] = []
            var rights: [CGFloat] = []
            for glyph in line.glyphs {
                let place = before + first.distance(to: glyph.index) - start
                while lefts.count < place {
                    lefts.append(rights.last ?? glyph.left)
                    rights.append(rights.last ?? glyph.left)
                }
                guard lefts.count == place else { continue }
                lefts.append(glyph.left)
                rights.append(glyph.right)
            }
            while lefts.count < next - start {
                lefts.append(rights.last ?? 0)
                rights.append(rights.last ?? 0)
            }
            let top = number > 0 ? (drawn[number - 1].bottom + line.top) / 2 : line.top
            let bottom = number + 1 < drawn.count ? (line.bottom + drawn[number + 1].top) / 2 : line.bottom
            return WordRow(start: start, lefts: lefts, rights: rights, top: top, bottom: bottom)
        }
        return WordRows(length: length, rows: rows)
    }
}
#endif
