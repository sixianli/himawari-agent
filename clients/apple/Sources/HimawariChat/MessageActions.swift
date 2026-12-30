import CoreText
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import SafariServices
import UIKit
#endif

struct MessageMenuActions {
    var reply: (() -> Void)?
    let copy: () -> Void
    var select: (() -> Void)?
    var quote: ((_ range: NSRange, _ shown: String) -> Void)? = nil
    var why: (() -> Void)? = nil
    var steps: (() -> Void)? = nil
    var words: WordsMenuActions? = nil
    var delete: (() -> Void)? = nil
    var sentAt: Date? = nil
}

struct WordsMenuActions {
    let choices: WordsChoices
    let move: ((_ jobRunId: String?) -> Void)?
    let show: () -> Void

    var entries: [MessageMenuEntry] {
        var entries: [MessageMenuEntry] = []
        if let move {
            entries += choices.jobs.map { job in
                MessageMenuEntry(id: "words.job.\(job.id)", title: L.format("receipt.changes.job", job.name), glyph: .moveInto, oneLine: true) { move(job.id) }
            }
            if choices.mayStandApart { entries.append(MessageMenuEntry(id: "words.apart", title: L.text("receipt.apart"), glyph: .standApart) { move(nil) }) }
        }
        entries.append(MessageMenuEntry(id: "words.where", title: L.text("receipt.title"), glyph: .wordsWent, run: show))
        return entries
    }
}

struct ShownSteps: Identifiable, Equatable {
    let id: String
    let runId: String
}

struct MessageMenuEntry: Identifiable {
    let id: String
    let title: String
    let glyph: MenuGlyph
    var oneLine = false
    var destructive = false
    let run: () -> Void
}

extension MessageMenuActions {
    var entries: [MessageMenuEntry] {
        var entries: [MessageMenuEntry] = []
        if let reply { entries.append(MessageMenuEntry(id: "reply", title: L.text("chat.menu.reply"), glyph: .reply, run: reply)) }
        entries.append(MessageMenuEntry(id: "copy", title: L.text("chat.menu.copy"), glyph: .copy, run: copy))
        if let select { entries.append(MessageMenuEntry(id: "select", title: L.text("chat.menu.select"), glyph: .select, run: select)) }
        if let why { entries.append(MessageMenuEntry(id: "why", title: L.text("chat.menu.why"), glyph: .why, run: why)) }
        if let steps { entries.append(MessageMenuEntry(id: "steps", title: L.text("chat.menu.steps"), glyph: .steps, run: steps)) }
        if let words { entries += words.entries }
        if let delete { entries.append(MessageMenuEntry(id: "delete", title: L.text("chat.menu.delete"), glyph: .delete, destructive: true, run: delete)) }
        return entries
    }
}

struct MessageMenuItems: View {
    let entries: [MessageMenuEntry]

    var body: some View {
        ForEach(entries) { entry in
            Button(entry.title, role: entry.destructive ? .destructive : nil, action: entry.run)
        }
    }
}

struct JumpToLatestButton: View {
    let action: () -> Void

    var body: some View {
        GlassCircleButton(Text(L.text("chat.jumpLatest")), size: DesignTokens.Chat.edgeJump, action: action) {
            Icon(.chevronDown, size: DesignTokens.IconSize.glassButton)
        }
        .accessibilityIdentifier("chat.jumpLatest")
        .background { CircleHalo(inner: DesignTokens.Chat.edgeJump / 2, outer: DesignTokens.Chat.edgeJump / 2 + DesignTokens.Chat.edgeHaloRing) }
    }
}

struct ChatToast: View {
    let text: String
    static let seconds = max(Double(DesignTokens.Chat.copiedToastSeconds), UserDefaults.standard.double(forKey: "himawari.chat.copiedSeconds"))

    var body: some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmText)
            .padding(.horizontal, DesignTokens.Chat.copiedToastPaddingHorizontal)
            .padding(.vertical, DesignTokens.Chat.copiedToastPaddingVertical)
            .glassEffect(.regular, in: Capsule())
            .accessibilityAddTraits(.isStaticText)
    }
}

#if os(iOS)
struct SafariView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        SFSafariViewController(url: url)
    }

    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

struct SafariLink: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

struct PressedAnswer {
    let layout: AnswerLayout
    let point: CGPoint
    let scrolled: [Int: CGFloat]
}

@MainActor
enum PressedPoint {
    private static var last: CGPoint?
    private static var answer: PressedAnswer?

    static func record(_ touch: UITouch) {
        TapTrail.began(touch)
        last = touch.location(in: nil)
        var current = touch.view
        while let view = current, !(view is AnswerView) { current = view.superview }
        answer = (current as? AnswerView)?.pressed(at: touch)
    }

    static func peek() -> CGPoint? {
        last
    }

    static func answer(for text: String) -> PressedAnswer? {
        guard let answer, text.hasPrefix(answer.layout.text) else { return nil }
        return answer
    }
}

final class PressPointRecognizer: UIGestureRecognizer {
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if let touch = touches.first { PressedPoint.record(touch) }
        state = .failed
    }
}

struct PressPointGesture: UIGestureRecognizerRepresentable {
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> PressPointRecognizer {
        let press = PressPointRecognizer()
        press.cancelsTouchesInView = false
        press.delaysTouchesBegan = false
        press.delaysTouchesEnded = false
        press.delegate = context.coordinator
        return press
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }
    }
}

enum WordAtPoint {
    @MainActor
    static func range(in view: UITextView, at offset: Int) -> UITextRange? {
        guard let position = view.position(from: view.beginningOfDocument, offset: offset) else { return nil }
        return word(in: view, around: position)
    }

    @MainActor
    static func range(in view: UITextView, at point: CGPoint) -> UITextRange? {
        guard view.bounds.contains(point), let position = view.closestPosition(to: point) else { return nil }
        return word(in: view, around: position)
    }

    @MainActor
    private static func word(in view: UITextView, around position: UITextPosition) -> UITextRange? {
        let offset = view.offset(from: view.beginningOfDocument, to: position)
        let text = view.attributedText.string as NSString
        let span = WordSpan.around(offset, in: text) ?? WordSpan.around(offset - 1, in: text)
        guard let span,
              let start = view.position(from: view.beginningOfDocument, offset: span.location),
              let end = view.position(from: start, offset: span.length)
        else {
            let next = view.position(from: position, offset: 1) ?? position
            return view.textRange(from: position, to: next)
        }
        return view.textRange(from: start, to: end)
    }
}

enum SelectionStart {
    private static let layoutTries = 20

    @MainActor
    static func textView(_ attributed: NSAttributedString, coordinator: SelectableTextView.Coordinator) -> UITextView {
        let view = PickingTextView.make()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.dataDetectorTypes = []
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.linkTextAttributes = [.foregroundColor: UIColor(Color.hmLink), .underlineStyle: NSUnderlineStyle.single.rawValue]
        view.attributedText = attributed
        view.delegate = coordinator
        view.accessibilityIdentifier = "chat.selectInPlace"
        let tap = WordTapRecognizer()
        tap.cancelsTouchesInView = false
        tap.delaysTouchesEnded = false
        tap.picked = { [weak view, weak coordinator] in
            guard let view, let coordinator, TapTrail.count >= 3 else { return }
            coordinator.pickParagraph(in: view)
        }
        view.addGestureRecognizer(tap)
        let menu = UIEditMenuInteraction(delegate: coordinator)
        view.addInteraction(menu)
        coordinator.menu = menu
        return view
    }

    @MainActor
    static func begin(_ view: UITextView, coordinator: SelectableTextView.Coordinator, word: @escaping @MainActor (UITextView) -> UITextRange?) {
        Task { @MainActor in
            for _ in 0..<layoutTries where view.window == nil || view.bounds.isEmpty {
                try? await Task.sleep(for: .milliseconds(8))
            }
            coordinator.view = view
            PickedRange.picking = coordinator
            KeyboardFold.shared.landed = PickedRange.landed
            NotificationCenter.default.addObserver(coordinator, selector: #selector(SelectableTextView.Coordinator.keyboardGone), name: UIResponder.keyboardDidHideNotification, object: nil)
            view.layoutIfNeeded()
            view.becomeFirstResponder()
            let whole = NSRange(location: 0, length: view.attributedText.length)
            if let kept = PickedRange.kept.map({ NSIntersectionRange($0, whole) }), kept.length > 0 {
                view.selectedRange = kept
            } else if let range = word(view) {
                view.selectedTextRange = range
                if TapTrail.isPicking, TapTrail.count >= 3 { coordinator.pickParagraph(in: view) }
            } else {
                view.selectedRange = whole
            }
            PickedRange.kept = view.selectedRange
            coordinator.started = true
            coordinator.showMenu()
        }
    }
}

struct SelectableTextView: UIViewRepresentable {
    let attributed: NSAttributedString
    var quote: ((NSRange, String) -> Void)?
    let end: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(end: end) }

    func makeUIView(context: Context) -> UITextView {
        let view = SelectionStart.textView(attributed, coordinator: context.coordinator)
        let pressed = PressedPoint.peek()
        SelectionStart.begin(view, coordinator: context.coordinator) { view in
            pressed.flatMap { WordAtPoint.range(in: view, at: view.convert($0, from: nil)) }
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.end = end
        context.coordinator.quote = quote
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? uiView.bounds.width
        guard width > 0, width.isFinite else { return nil }
        let fitted = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: ceil(fitted.height))
    }

    final class Coordinator: NSObject, UITextViewDelegate, @preconcurrency UIEditMenuInteractionDelegate {
        var end: () -> Void
        var quote: ((NSRange, String) -> Void)?
        var started = false
        var menu: UIEditMenuInteraction?
        weak var view: UITextView?
        fileprivate var written: String?
        private var growing = false

        init(end: @escaping () -> Void) {
            self.end = end
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard started, !growing, textView.window != nil, PickedRange.picking === self else { return }
            guard textView.selectedRange.length == 0 else {
                PickedRange.kept = textView.selectedRange
                return
            }
            if TapTrail.isPicking {
                pickParagraph(in: textView)
                return
            }
            DispatchQueue.main.async { [weak self, weak textView] in
                guard let self, let textView, textView.window != nil, PickedRange.picking === self, textView.selectedRange.length == 0 else { return }
                started = false
                end()
            }
        }

        func pickParagraph(in view: UITextView) {
            guard let kept = PickedRange.kept ?? (view.selectedRange.length > 0 ? view.selectedRange : nil) else { return }
            let text = view.attributedText.string as NSString
            guard kept.location < text.length else { return }
            var paragraph = text.paragraphRange(for: NSRange(location: kept.location, length: 0))
            while paragraph.length > 0, text.substring(with: NSRange(location: NSMaxRange(paragraph) - 1, length: 1)).first?.isNewline == true { paragraph.length -= 1 }
            guard paragraph.length > 0 else { return }
            PickedRange.kept = paragraph
            if view.selectedRange != paragraph { view.selectedRange = paragraph }
            showMenu()
        }

        @objc func keyboardGone() {
            menu?.updateVisibleMenuPosition(animated: true)
        }

        func showMenu() {
            guard started, let view, let window = view.window, view.selectedRange.length > 0 else { return }
            let rect = picked(in: view)
            guard !rect.isNull, !rect.isInfinite else { return }
            let point = CGPoint(x: rect.midX, y: rect.minY)
            guard window.bounds.contains(view.convert(point, to: window)) else { return }
            menu?.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
        }

        private func picked(in view: UITextView) -> CGRect {
            guard let range = view.selectedTextRange else { return .null }
            return view.selectionRects(for: range).map(\.rect).filter { !$0.isEmpty }.reduce(.null) { $0.union($1) }
        }

        func editMenuInteraction(_ interaction: UIEditMenuInteraction, targetRectFor configuration: UIEditMenuConfiguration) -> CGRect {
            guard let view else { return .null }
            return picked(in: view).insetBy(dx: 0, dy: -DesignTokens.Chat.pickMenuGap)
        }

        fileprivate func grow(_ view: UITextView, to text: String, _ next: () -> NSAttributedString) {
            guard written != text else { return }
            written = text
            let shown = next()
            let old = view.textStorage.string as NSString
            let same = min(old.commonPrefix(with: shown.string, options: .literal).utf16.count, old.length)
            let kept = view.selectedRange
            growing = true
            view.textStorage.replaceCharacters(in: NSRange(location: same, length: old.length - same), with: shown.attributedSubstring(from: NSRange(location: same, length: shown.length - same)))
            let whole = NSRange(location: 0, length: shown.length)
            if view.selectedRange != kept { view.selectedRange = NSIntersectionRange(kept, whole) }
            growing = false
        }

        func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
            view.map { withQuote(suggestedActions, of: $0, range: $0.selectedRange) }
        }

        func textView(_ textView: UITextView, editMenuForTextInRanges ranges: [NSValue], suggestedActions: [UIMenuElement]) -> UIMenu? {
            withQuote(suggestedActions, of: textView, range: textView.selectedRange)
        }

        private func withQuote(_ suggested: [UIMenuElement], of view: UITextView, range: NSRange) -> UIMenu {
            guard quote != nil, range.length > 0 else { return UIMenu(children: suggested) }
            let shown = view.attributedText.string
            let ask = UIAction(title: L.text("chat.menu.quote"), image: MenuGlyph.reply.image) { [weak self] _ in
                self?.quote?(range, shown)
            }
            var children = suggested
            let copy = children.firstIndex { ($0 as? UIMenu)?.identifier == .standardEdit }
            children.insert(ask, at: copy.map { $0 + 1 } ?? 0)
            return UIMenu(children: children)
        }
    }
}

struct AnswerSelectionView: UIViewRepresentable {
    let text: String
    var streaming = false
    let muted: Bool
    let width: CGFloat
    var quote: ((NSRange, String) -> Void)?
    let end: () -> Void

    func makeCoordinator() -> SelectableTextView.Coordinator { SelectableTextView.Coordinator(end: end) }

    func makeUIView(context: Context) -> UITextView {
        let layout = layout(in: context)
        let selection = AnswerSelection.make(layout)
        context.coordinator.written = text
        let view = SelectionStart.textView(Self.shown(selection.string), coordinator: context.coordinator)
        view.textContainer.widthTracksTextView = false
        view.textContainer.size = CGSize(width: layout.style.width, height: .greatestFiniteMagnitude)
        let pressed = PressedPoint.answer(for: text)
        SelectionStart.begin(view, coordinator: context.coordinator) { view in
            guard let pressed else { return nil }
            let drawn = pressed.layout === layout ? selection : AnswerSelection.make(pressed.layout)
            guard let offset = drawn.offset(at: pressed.point, scrolled: pressed.scrolled) else { return nil }
            return WordAtPoint.range(in: view, at: offset)
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.end = end
        context.coordinator.quote = quote
        context.coordinator.grow(view, to: text) { Self.shown(AnswerSelection.make(layout(in: context)).string) }
    }

    private func layout(in context: Context) -> AnswerLayout {
        let style = AnswerStyle.make(width: width, environment: context.environment, muted: muted)
        return AnswerLayouts.shared.layout(text, streaming: streaming, style: style)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let layout = layout(in: context)
        let fitted = uiView.sizeThatFits(CGSize(width: layout.style.width, height: .greatestFiniteMagnitude))
        return CGSize(width: layout.size.width, height: ceil(max(fitted.height, layout.size.height)))
    }

    static func shown(_ string: NSAttributedString) -> NSAttributedString {
        let shown = NSMutableAttributedString(attributedString: string)
        let key = NSAttributedString.Key(kCTForegroundColorAttributeName as String)
        string.enumerateAttribute(key, in: NSRange(location: 0, length: string.length)) { value, range, _ in
            guard let value else { return }
            shown.addAttribute(.foregroundColor, value: UIColor(cgColor: value as! CGColor), range: range)
        }
        return shown
    }
}

enum SelectableText {
    @MainActor
    static func owner(_ shown: String, color: Color, face: ChatTypeface, textSize: DynamicTypeSize) -> NSAttributedString {
        let token = DesignTokens.TypeScale.bubble
        let font = face.font(token, script: ChatScript.of(shown))
        let natural = CTFontGetAscent(font) + CTFontGetDescent(font)
        let line = max(natural, (token.lineHeight ?? natural) * TextScale.ratio(for: textSize, style: token.textStyle))
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = line
        paragraph.maximumLineHeight = line
        let result = NSMutableAttributedString(string: shown, attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTLanguageAttributeName as String): ChatFont.fullWidthPunctuationTypesetting,
            .foregroundColor: UIColor(color),
            .paragraphStyle: paragraph,
            .lineRaise: (line - natural) / 2,
        ])
        for spot in TextSpacing.spots(in: shown, code: []) {
            result.addAttribute(.kern, value: ChatSpacing.kern(for: spot.rule, font: font), range: spot.range)
        }
        return result
    }
}
#endif
