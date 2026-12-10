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
    var sentAt: Date? = nil
}

struct ShownSteps: Identifiable {
    let id: String
    let runId: String
}

extension View {
    @ViewBuilder
    func messageMenu(_ actions: MessageMenuActions?, ownPreview: Bool = false) -> some View {
        #if os(iOS)
        if let actions {
            if ownPreview {
                modifier(FramedMessageMenu(actions: actions))
            } else {
                contextMenu { MessageMenuItems(actions: actions) }
            }
        } else {
            self
        }
        #else
        self
        #endif
    }
}

#if os(iOS)
struct MessageMenuItems: View {
    let actions: MessageMenuActions

    var body: some View {
        if let sentAt = actions.sentAt {
            Section(BubbleTime.label(sentAt, now: Date())) { items }
        } else {
            items
        }
    }

    @ViewBuilder
    private var items: some View {
        if let reply = actions.reply {
            Button(action: reply) { Label(L.text("chat.menu.reply"), systemImage: "arrowshape.turn.up.left") }
        }
        Button(action: actions.copy) { Label(L.text("chat.menu.copy"), systemImage: "doc.on.doc") }
        Button(action: actions.select) { Label(L.text("chat.menu.select"), systemImage: "text.cursor") }
        if let why = actions.why {
            Button(action: why) { Label(L.text("chat.menu.why"), systemImage: "questionmark.circle") }
        }
        if let steps = actions.steps {
            Button(action: steps) { Label(L.text("chat.menu.steps"), systemImage: "list.bullet") }
        }
    }
}

extension MessageMenuItems {
    static func menu(_ actions: MessageMenuActions) -> UIMenu {
        var children: [UIMenuElement] = []
        if let reply = actions.reply {
            children.append(UIAction(title: L.text("chat.menu.reply"), image: UIImage(systemName: "arrowshape.turn.up.left")) { _ in reply() })
        }
        children.append(UIAction(title: L.text("chat.menu.copy"), image: UIImage(systemName: "doc.on.doc")) { _ in actions.copy() })
        children.append(UIAction(title: L.text("chat.menu.select"), image: UIImage(systemName: "text.cursor")) { _ in actions.select() })
        if let why = actions.why {
            children.append(UIAction(title: L.text("chat.menu.why"), image: UIImage(systemName: "questionmark.circle")) { _ in why() })
        }
        if let steps = actions.steps {
            children.append(UIAction(title: L.text("chat.menu.steps"), image: UIImage(systemName: "list.bullet")) { _ in steps() })
        }
        return UIMenu(title: actions.sentAt.map { BubbleTime.label($0, now: Date()) } ?? "", children: children)
    }
}

struct FramedMessageMenu: ViewModifier {
    let actions: MessageMenuActions
    @State private var width: CGFloat?

    private static let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous)

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .contextMenu {
                MessageMenuItems(actions: actions)
            } preview: {
                content
                    .frame(width: width)
                    .background(Color.hmBubble, in: Self.shape)
                    .clipShape(Self.shape)
            }
    }
}
#endif

struct SelectableMessage: Identifiable, Equatable {
    let id: String
    let text: String
    let fromAgent: Bool
}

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

struct CopiedToast: View {
    var body: some View {
        Text(L.text("chat.copied"))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmText)
            .padding(.horizontal, DesignTokens.Chat.copiedToastPaddingHorizontal)
            .padding(.vertical, DesignTokens.Chat.copiedToastPaddingVertical)
            .glassEffect(.regular, in: Capsule())
            .accessibilityAddTraits(.isStaticText)
    }
}

#if os(iOS)
enum Pasteboard {
    @MainActor
    static func copy(_ text: String) {
        UIPasteboard.general.string = text
    }
}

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

@MainActor
enum PressedPoint {
    private static var last: CGPoint?

    static func record(_ point: CGPoint) { last = point }

    static func take() -> CGPoint? {
        defer { last = nil }
        return last
    }
}

final class PressPointRecognizer: UIGestureRecognizer {
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if let touch = touches.first { PressedPoint.record(touch.location(in: nil)) }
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
    static func range(in view: UITextView, at point: CGPoint) -> UITextRange? {
        guard view.bounds.contains(point), let position = view.closestPosition(to: point) else { return nil }
        let tokenizer = view.tokenizer
        if let word = tokenizer.rangeEnclosingPosition(position, with: .word, inDirection: .storage(.forward)) { return word }
        if let word = tokenizer.rangeEnclosingPosition(position, with: .word, inDirection: .storage(.backward)) { return word }
        return view.characterRange(byExtending: position, in: .right)
    }
}

struct SelectableTextView: UIViewRepresentable {
    let attributed: NSAttributedString
    let end: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(end: end) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.adjustsFontForContentSizeCategory = true
        view.dataDetectorTypes = []
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.linkTextAttributes = [.foregroundColor: UIColor(Color.hmLink), .underlineStyle: NSUnderlineStyle.single.rawValue]
        view.attributedText = attributed
        view.delegate = context.coordinator
        view.accessibilityIdentifier = "chat.selectInPlace"
        let menu = UIEditMenuInteraction(delegate: nil)
        view.addInteraction(menu)
        context.coordinator.menu = menu
        let pressed = PressedPoint.take()
        DispatchQueue.main.async {
            view.becomeFirstResponder()
            if let pressed, let word = WordAtPoint.range(in: view, at: view.convert(pressed, from: nil)) {
                view.selectedTextRange = word
            } else {
                view.selectedRange = NSRange(location: 0, length: attributed.length)
            }
            context.coordinator.started = true
            let rect = view.selectedTextRange.map { view.firstRect(for: $0) } ?? .null
            let point = rect.isNull || rect.isInfinite ? CGPoint(x: view.bounds.midX, y: view.bounds.minY) : CGPoint(x: rect.midX, y: rect.minY)
            menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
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

enum SelectableText {
    @MainActor
    static func attributed(_ message: SelectableMessage, color: Color = .hmText) -> NSAttributedString {
        let result = NSMutableAttributedString()
        let size = message.fromAgent ? DesignTokens.TypeScale.answer.size : DesignTokens.TypeScale.bubble.size
        let body = scaled(message.fromAgent ? AnswerFont.make(size: size, semibold: false) as UIFont : UIFont.systemFont(ofSize: size))
        let bold = scaled(message.fromAgent ? AnswerFont.make(size: size, semibold: true) as UIFont : UIFont.systemFont(ofSize: size, weight: .semibold))
        let mono = scaled(UIFont.monospacedSystemFont(ofSize: DesignTokens.TypeScale.secondary.size, weight: .regular))
        let text = UIColor(color)
        let muted = UIColor(Color.hmMuted)
        func paragraph(_ spacing: CGFloat) -> NSParagraphStyle {
            let style = NSMutableParagraphStyle()
            style.paragraphSpacing = spacing
            return style
        }
        func inline(_ source: String, color: UIColor = text) -> NSAttributedString {
            let parsed = AnswerText.inline(source)
            let out = NSMutableAttributedString()
            for run in parsed.runs {
                let piece = String(parsed[run.range].characters)
                var font = body
                let intent = run.inlinePresentationIntent ?? []
                if intent.contains(.stronglyEmphasized) { font = bold }
                if intent.contains(.code) { font = mono }
                if intent.contains(.emphasized), let italic = font.fontDescriptor.withSymbolicTraits(.traitItalic) {
                    font = UIFont(descriptor: italic, size: font.pointSize)
                }
                var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
                if message.fromAgent { attributes[NSAttributedString.Key(kCTLanguageAttributeName as String)] = AnswerFont.fullWidthPunctuationTypesetting }
                if let link = run.link { attributes[.link] = link }
                out.append(NSAttributedString(string: piece, attributes: attributes))
            }
            return out
        }
        let gap = DesignTokens.Chat.answerBlockGap
        func add(_ piece: NSAttributedString) {
            if result.length > 0 { result.append(NSAttributedString(string: "\n")) }
            let block = NSMutableAttributedString(attributedString: piece)
            block.addAttribute(.paragraphStyle, value: paragraph(gap), range: NSRange(location: 0, length: block.length))
            result.append(block)
        }
        guard message.fromAgent else {
            add(inline(MessageCopy.text(message.text, fromAgent: false)))
            return result
        }
        for block in AnswerMarkdown.blocks(message.text) {
            switch block {
            case let .paragraph(source):
                add(inline(source))
            case let .heading(_, source):
                let heading = NSMutableAttributedString(attributedString: inline(source))
                heading.addAttribute(.font, value: bold, range: NSRange(location: 0, length: heading.length))
                add(heading)
            case let .bullets(items):
                for item in items {
                    let line = NSMutableAttributedString(string: "•\t", attributes: [.font: body, .foregroundColor: text])
                    line.append(inline(item))
                    add(line)
                }
            case let .numbered(start, items):
                for (offset, item) in items.enumerated() {
                    let line = NSMutableAttributedString(string: "\(start + offset).\t", attributes: [.font: body, .foregroundColor: text])
                    line.append(inline(item))
                    add(line)
                }
            case let .quote(source):
                add(inline(source, color: muted))
            case let .code(_, source):
                add(NSAttributedString(string: source, attributes: [.font: mono, .foregroundColor: text]))
            case let .table(header, rows):
                for row in [header] + rows {
                    let line = NSMutableAttributedString()
                    for (index, cell) in row.enumerated() {
                        if index > 0 { line.append(NSAttributedString(string: "\t", attributes: [.font: body])) }
                        line.append(inline(cell))
                    }
                    add(line)
                }
            case .rule:
                add(NSAttributedString(string: "———", attributes: [.font: body, .foregroundColor: muted]))
            }
        }
        return result
    }

    private static func scaled(_ font: UIFont) -> UIFont {
        UIFontMetrics(forTextStyle: .body).scaledFont(for: font)
    }
}
#endif
