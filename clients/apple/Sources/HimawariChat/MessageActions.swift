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
    let select: () -> Void
    var why: (() -> Void)? = nil
    var steps: (() -> Void)? = nil
    var delete: (() -> Void)? = nil
    var sentAt: Date? = nil
}

struct ShownSteps: Identifiable {
    let id: String
    let runId: String
}

struct MessageMenuEntry: Identifiable {
    let id: String
    let title: String
    let glyph: MenuGlyph
    var destructive = false
    let run: () -> Void
}

extension MessageMenuActions {
    var entries: [MessageMenuEntry] {
        var entries: [MessageMenuEntry] = []
        if let reply { entries.append(MessageMenuEntry(id: "reply", title: L.text("chat.menu.reply"), glyph: .reply, run: reply)) }
        entries.append(MessageMenuEntry(id: "copy", title: L.text("chat.menu.copy"), glyph: .copy, run: copy))
        entries.append(MessageMenuEntry(id: "select", title: L.text("chat.menu.select"), glyph: .select, run: select))
        if let why { entries.append(MessageMenuEntry(id: "why", title: L.text("chat.menu.why"), glyph: .why, run: why)) }
        if let steps { entries.append(MessageMenuEntry(id: "steps", title: L.text("chat.menu.steps"), glyph: .steps, run: steps)) }
        if let delete { entries.append(MessageMenuEntry(id: "delete", title: L.text("chat.menu.delete"), glyph: .delete, destructive: true, run: delete)) }
        return entries
    }
}

#if os(iOS)
struct MessageMenuItems: View {
    let actions: MessageMenuActions

    var body: some View {
        ForEach(actions.entries) { entry in
            Button(entry.title, role: entry.destructive ? .destructive : nil, action: entry.run)
        }
    }
}
#endif

struct JumpToLatestButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Icon(.chevronDown, size: DesignTokens.IconSize.listRow)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .controlSize(.large)
        .accessibilityLabel(Text(L.text("chat.jumpLatest")))
        .accessibilityIdentifier("chat.jumpLatest")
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
        last = touch.location(in: nil)
        var current = touch.view
        while let view = current, !(view is AnswerView) { current = view.superview }
        answer = (current as? AnswerView)?.pressed(at: touch)
    }

    static func peek() -> CGPoint? {
        last
    }

    static func take() -> CGPoint? {
        defer { last = nil }
        return last
    }

    static func takeAnswer(for text: String) -> PressedAnswer? {
        defer { answer = nil }
        guard let answer, answer.layout.text == text else { return nil }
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
        else { return view.characterRange(byExtending: position, in: .right) }
        return view.textRange(from: start, to: end)
    }
}

enum SelectionStart {
    @MainActor
    static func textView(_ attributed: NSAttributedString, coordinator: SelectableTextView.Coordinator) -> UITextView {
        let view = UITextView()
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
        let menu = UIEditMenuInteraction(delegate: nil)
        view.addInteraction(menu)
        coordinator.menu = menu
        return view
    }

    @MainActor
    static func begin(_ view: UITextView, coordinator: SelectableTextView.Coordinator, word: @escaping @MainActor (UITextView) -> UITextRange?) {
        DispatchQueue.main.async {
            view.layoutIfNeeded()
            view.becomeFirstResponder()
            if let range = word(view) {
                view.selectedTextRange = range
            } else {
                view.selectedRange = NSRange(location: 0, length: view.attributedText.length)
            }
            coordinator.started = true
            let rect = view.selectedTextRange.map { view.firstRect(for: $0) } ?? .null
            let point = rect.isNull || rect.isInfinite ? CGPoint(x: view.bounds.midX, y: view.bounds.minY) : CGPoint(x: rect.midX, y: rect.minY)
            coordinator.menu?.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
        }
    }
}

struct SelectableTextView: UIViewRepresentable {
    let attributed: NSAttributedString
    let end: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(end: end) }

    func makeUIView(context: Context) -> UITextView {
        let view = SelectionStart.textView(attributed, coordinator: context.coordinator)
        view.adjustsFontForContentSizeCategory = true
        let pressed = PressedPoint.take()
        SelectionStart.begin(view, coordinator: context.coordinator) { view in
            pressed.flatMap { WordAtPoint.range(in: view, at: view.convert($0, from: nil)) }
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.end = end
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? uiView.bounds.width
        guard width > 0, width.isFinite else { return nil }
        let fitted = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: ceil(fitted.height))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var end: () -> Void
        var started = false
        var menu: UIEditMenuInteraction?

        init(end: @escaping () -> Void) {
            self.end = end
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard started, textView.selectedRange.length == 0 else { return }
            started = false
            end()
        }
    }
}

struct AnswerSelectionView: UIViewRepresentable {
    let text: String
    let muted: Bool
    let width: CGFloat
    let end: () -> Void

    func makeCoordinator() -> SelectableTextView.Coordinator { SelectableTextView.Coordinator(end: end) }

    func makeUIView(context: Context) -> UITextView {
        let style = AnswerStyle.make(width: width, environment: context.environment, muted: muted)
        let layout = AnswerLayouts.shared.layout(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        let view = SelectionStart.textView(Self.shown(selection.string), coordinator: context.coordinator)
        view.textContainer.widthTracksTextView = false
        view.textContainer.size = CGSize(width: layout.style.width, height: .greatestFiniteMagnitude)
        let pressed = PressedPoint.takeAnswer(for: text)
        _ = PressedPoint.take()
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
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let style = AnswerStyle.make(width: width, environment: context.environment, muted: muted)
        let layout = AnswerLayouts.shared.layout(text, streaming: false, style: style)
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
    static func owner(_ raw: String, color: Color, font choice: ChatFontChoice, textSize: DynamicTypeSize) -> NSAttributedString {
        let size = DesignTokens.TypeScale.bubble.size
        let script = ChatScript.of(raw)
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(textSize))
        let metrics = UIFontMetrics(forTextStyle: .body)
        let body = metrics.scaledFont(for: ChatFont.uiFont(size: size, semibold: false, choice: choice, script: script), compatibleWith: traits)
        let bold = metrics.scaledFont(for: ChatFont.uiFont(size: size, semibold: true, choice: choice, script: script), compatibleWith: traits)
        let mono = metrics.scaledFont(for: UIFont.monospacedSystemFont(ofSize: DesignTokens.TypeScale.secondary.size, weight: .regular), compatibleWith: traits)
        let text = UIColor(color)
        let parsed = AnswerText.inline(MessageCopy.text(raw, fromAgent: false))
        let result = NSMutableAttributedString()
        for run in parsed.runs {
            let piece = String(parsed[run.range].characters)
            var font = body
            let intent = run.inlinePresentationIntent ?? []
            if intent.contains(.stronglyEmphasized) { font = bold }
            if intent.contains(.code) { font = mono }
            if intent.contains(.emphasized), let italic = font.fontDescriptor.withSymbolicTraits(.traitItalic) {
                font = UIFont(descriptor: italic, size: font.pointSize)
            }
            var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: text]
            if let link = run.link { attributes[.link] = link }
            result.append(NSAttributedString(string: piece, attributes: attributes))
        }
        return result
    }
}
#endif
