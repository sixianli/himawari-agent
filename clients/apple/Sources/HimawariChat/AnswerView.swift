#if os(iOS)
import CoreText
import HimawariCore
import HimawariDesign
import SwiftUI
import UIKit

final class AnswerImage: @unchecked Sendable {
    let image: CGImage

    init(_ image: CGImage) {
        self.image = image
    }
}

enum AnswerPainter {
    nonisolated(unsafe) private static let images: NSCache<NSString, AnswerImage> = {
        let cache = NSCache<NSString, AnswerImage>()
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    nonisolated(unsafe) static var moving = false

    static func cached(_ key: String) -> CGImage? {
        images.object(forKey: key as NSString)?.image
    }

    static func store(_ image: CGImage, _ key: String) {
        images.setObject(AnswerImage(image), forKey: key as NSString, cost: image.bytesPerRow * image.height)
    }

    static func paint(size: CGSize, scale: CGFloat, draw: (CGContext, CGFloat) -> Void) -> CGImage? {
        let pixelWidth = Int((size.width * scale).rounded(.up))
        let pixelHeight = Int((size.height * scale).rounded(.up))
        guard pixelWidth > 0, pixelHeight > 0,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: pixelWidth, height: pixelHeight, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        context.scaleBy(x: scale, y: scale)
        context.textMatrix = .identity
        draw(context, size.height)
        return context.makeImage()
    }

    static func draw(_ box: AnswerTextBox, offset: CGPoint, in context: CGContext, height: CGFloat, palette: AnswerPalette) {
        func flipped(_ rect: CGRect) -> CGRect {
            CGRect(x: offset.x + rect.minX, y: height - (offset.y + rect.maxY), width: rect.width, height: rect.height)
        }
        context.setFillColor(palette.fill)
        for mark in box.marks {
            context.addPath(AnswerMark(rect: flipped(mark.rect), starts: mark.starts, ends: mark.ends).path)
            context.fillPath()
        }
        for line in box.lines {
            context.textPosition = CGPoint(x: offset.x + line.origin.x, y: height - (offset.y + line.origin.y))
            CTLineDraw(line.line, context)
        }
        context.setFillColor(palette.link)
        for link in box.links {
            for underline in link.underlines { context.fill(flipped(underline)) }
        }
        if let dot = box.dot {
            context.setFillColor(palette.dot)
            context.fillEllipse(in: flipped(dot))
        }
    }

    static func image(for box: AnswerTextBox, palette: AnswerPalette, scale: CGFloat) -> CGImage? {
        paint(size: box.frame.size, scale: scale) { context, height in
            draw(box, offset: .zero, in: context, height: height, palette: palette)
        }
    }

    static func image(for table: AnswerTableBox, palette: AnswerPalette, scale: CGFloat) -> CGImage? {
        paint(size: table.frame.size, scale: scale) { context, height in
            context.setFillColor(palette.separator)
            let hairline = 1 / max(scale, 1)
            for y in table.separators {
                context.fill(CGRect(x: 0, y: height - y - hairline, width: table.frame.width, height: hairline))
            }
            for cell in table.cells {
                draw(cell, offset: cell.frame.origin, in: context, height: height, palette: palette)
            }
        }
    }
}

final class AnswerPaintedLayer: CALayer, @unchecked Sendable {
    var key = ""

    override func action(forKey event: String) -> CAAction? {
        NSNull()
    }

    @MainActor
    func show(key: String, scale: CGFloat, make: @escaping @Sendable () -> CGImage?) {
        self.key = key
        contentsScale = scale
        contentsGravity = .resize
        if let image = AnswerPainter.cached(key) {
            contents = image
            return
        }
        guard AnswerPainter.moving else {
            let image = make()
            if let image { AnswerPainter.store(image, key) }
            contents = image
            return
        }
        contents = nil
        let wanted = key
        Task { @MainActor [weak self] in
            let painted = await Task.detached(priority: .userInitiated) { () -> AnswerImage? in
                guard let image = make() else { return nil }
                AnswerPainter.store(image, wanted)
                return AnswerImage(image)
            }.value
            guard let painted, let self, self.key == wanted else { return }
            self.contents = painted.image
        }
    }
}

final class AnswerLinkElement: UIAccessibilityElement {
    var url: URL?
    var open: (URL) -> Void = { _ in }

    override func accessibilityActivate() -> Bool {
        guard let url else { return false }
        open(url)
        return true
    }
}

struct OpenedCode: Identifiable {
    let id = UUID()
    let title: String
    let text: String
}

@MainActor
final class AnswerView: UIView {
    var open: (URL) -> Void = { _ in }
    var copyCode: (String) -> Void = { _ in }
    var openCode: (OpenedCode) -> Void = { _ in }
    var codeMenu: (String) -> MessageMenuActions? = { _ in nil }
    var copyFile: DrawingCopy?
    var openDrawing: (OpenedDrawing) -> Void = { _ in }
    var showsLikeness = false
    weak var liftBoard: LiftBoard?
    var ready: () -> Void = {}
    var pickWord: (() -> Void)?

    private(set) var shown: AnswerLayout?
    private var pending: (text: String, style: AnswerStyle, drawings: DrawingSlots)?
    private var wanted: String?
    private var building = false
    private var painted: [AnswerPaintedLayer] = []
    private var shapes: [CALayer] = []
    private var blocks: [UIView] = []
    private var drawn: [AnswerDrawingView] = []
    private var elements: [UIAccessibilityElement] = []
    private var pointed: PickedWords?
    private var pointers: [CALayer] = []
    private(set) var picking: PickingTextView?
    private var picker: SelectableTextView.Coordinator?
    private var sliding: [NSKeyValueObservation] = []
    private var picks: (quote: ((NSRange, String) -> Void)?, end: () -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        addGestureRecognizer(tap)
        let word = WordTapRecognizer()
        word.cancelsTouchesInView = false
        word.delaysTouchesEnded = false
        word.leaves = { [weak self] touch in
            guard let self else { return true }
            return touch.view is PickingTextView || self.pickWord == nil || self.link(at: touch.location(in: self)) != nil
        }
        word.picked = { [weak self] in
            if TapTrail.count == 2 { self?.pickWord?() }
        }
        addGestureRecognizer(word)
        accessibilityIdentifier = "chat.answer"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    override var intrinsicContentSize: CGSize {
        shown?.size ?? .zero
    }

    func layout(for text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots = .none) -> AnswerLayout {
        let layouts = AnswerLayouts.shared
        if let found = layouts.cached(text, streaming: streaming, style: style, drawings: drawings) {
            show(found)
            return found
        }
        if streaming, let shown, shown.streaming, shown.style == style {
            pending = (text, style, drawings)
            wanted = text
            buildPending()
            return shown
        }
        let made = layouts.layout(text, streaming: streaming, style: style, drawings: drawings)
        show(made)
        return made
    }

    private func buildPending() {
        guard !building, let next = pending else { return }
        pending = nil
        building = true
        Task.detached(priority: .userInitiated) { [weak self] in
            #if DEBUG
            AnswerLayoutBench.takeAsLongAsASlowerPhone()
            #endif
            let made = AnswerLayouts.shared.build(next.text, streaming: true, style: next.style, drawings: next.drawings)
            await MainActor.run {
                guard let self else { return }
                self.building = false
                self.showBuilt(made)
                self.buildPending()
            }
        }
    }

    private func showBuilt(_ made: AnswerLayout) {
        guard let shown, shown.streaming, shown.style == made.style, made !== shown, wanted?.hasPrefix(made.text) == true else { return }
        show(made)
        ready()
    }

    func show(_ layout: AnswerLayout) {
        guard layout !== shown else { return }
        shown = layout
        rebuild(layout)
        invalidateIntrinsicContentSize()
        keepPicking()
    }

    func pick(quote: ((NSRange, String) -> Void)?, end: @escaping () -> Void) {
        let starts = picks == nil
        picks = (quote, end)
        picker?.quote = quote
        picker?.end = end
        if starts { keepPicking() }
    }

    func stopPicking() {
        guard picks != nil else { return }
        picks = nil
        sliding = []
        picker?.started = false
        picking?.removeFromSuperview()
        picking = nil
        picker = nil
    }

    private func keepPicking() {
        guard let picks, let shown else { return }
        let selection = AnswerSelection.make(shown)
        if let picking, let picker {
            picker.grow(picking, to: selection)
        } else {
            let picker = SelectableTextView.Coordinator(end: picks.end)
            picker.quote = picks.quote
            let view = SelectionStart.textView(selection.string, rows: selection.words, coordinator: picker)
            view.scrolled = { [weak self] in self?.scrolled ?? [:] }
            view.leaves = { [weak self] in self?.slides(at: $0) ?? false }
            view.frame = bounds
            addSubview(view)
            self.picker = picker
            picking = view
            let pressed = PressedPoint.answer(for: shown.text)
            SelectionStart.begin(view, coordinator: picker) { view in
                guard let pressed else { return nil }
                let drawn = pressed.layout === shown ? selection : AnswerSelection.make(pressed.layout)
                return drawn.words.character(at: pressed.point, scrolled: pressed.scrolled).flatMap { WordAtPoint.range(in: view, at: $0) }
            }
        }
        if let picking { bringSubviewToFront(picking) }
        sliding = scrollers.map { scroller in
            scroller.observe(\.contentOffset) { [weak self] _, _ in
                MainActor.assumeIsolated { self?.picking?.refresh() }
            }
        }
    }

    private var scrollers: [UIScrollView] {
        blocks.filter { !($0 is AnswerDrawingView) }.flatMap { $0.subviews.compactMap { $0 as? UIScrollView } }
    }

    private func slides(at point: CGPoint) -> Bool {
        if scrollers.contains(where: { $0.contentSize.width > $0.bounds.width + 1 && $0.convert($0.bounds, to: self).contains(point) }) { return true }
        return blocks.contains { block in block.subviews.contains { $0 is UIControl && $0.convert($0.bounds, to: self).contains(point) } }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        picking?.frame = bounds
    }

    private func rebuild(_ layout: AnswerLayout) {
        pointed = nil
        pointers.forEach { $0.removeFromSuperlayer() }
        pointers = []
        painted.forEach { $0.removeFromSuperlayer() }
        shapes.forEach { $0.removeFromSuperlayer() }
        blocks.filter { !($0 is AnswerDrawingView) }.forEach { $0.removeFromSuperview() }
        painted = []
        shapes = []
        blocks = []
        elements = []
        let scale = layout.style.displayScale
        let palette = layout.palette
        var kept = drawn
        drawn = []
        for (index, piece) in layout.pieces.enumerated() {
            let key = "\(layout.id)#\(index)"
            switch piece {
            case let .text(box):
                let layer = AnswerPaintedLayer()
                layer.frame = box.frame
                layer.show(key: key, scale: scale) { AnswerPainter.image(for: box, palette: palette, scale: scale) }
                self.layer.addSublayer(layer)
                painted.append(layer)
                addElements(for: box, offset: .zero)
            case let .bar(rect):
                addShape(rect, color: palette.separator, radius: rect.width / 2)
            case let .rule(rect):
                addShape(rect, color: palette.separator)
            case let .dot(rect):
                addShape(rect, color: palette.dot, radius: rect.width / 2)
            case let .code(box):
                let view = AnswerCodeView(box: box, palette: palette, scale: scale, key: key)
                view.copy = { [weak self] in self?.copyCode($0) }
                view.open = { [weak self] in self?.openCode($0) }
                view.menu = { [weak self] in self?.codeMenu($0) }
                view.board = { [weak self] in self?.liftBoard }
                addSubview(view)
                blocks.append(view)
            case let .table(box):
                let view = AnswerTableView(box: box, palette: palette, scale: scale, key: key)
                addSubview(view)
                blocks.append(view)
            case let .drawing(box):
                let block = drawingBlock(box)
                let view: AnswerDrawingView
                if let same = kept.firstIndex(where: { $0.file?.fileId == box.file?.fileId }) {
                    view = kept.remove(at: same)
                    view.show(block)
                } else {
                    view = AnswerDrawingView(block)
                }
                view.frame = box.frame
                if view.superview !== self { addSubview(view) }
                blocks.append(view)
                drawn.append(view)
            }
        }
        kept.forEach { $0.removeFromSuperview() }
    }

    private func drawingBlock(_ box: AnswerDrawingBox) -> DrawingBlock {
        DrawingBlock(caption: box.caption, file: box.file, isLikeness: showsLikeness, copy: copyFile) { [weak self] file in
            self?.openDrawing(OpenedDrawing(file: file, caption: box.caption))
        }
    }

    private func addShape(_ rect: CGRect, color: CGColor, radius: CGFloat = .zero) {
        let shape = CALayer()
        shape.frame = rect
        shape.backgroundColor = color
        shape.cornerRadius = radius
        shape.actions = ["bounds": NSNull(), "position": NSNull(), "contents": NSNull()]
        layer.addSublayer(shape)
        shapes.append(shape)
    }

    private func addElements(for box: AnswerTextBox, offset: CGPoint) {
        guard !box.spoken.isEmpty else { return }
        let element = UIAccessibilityElement(accessibilityContainer: self)
        element.accessibilityLabel = box.spoken
        element.accessibilityFrameInContainerSpace = box.frame.offsetBy(dx: offset.x, dy: offset.y)
        element.accessibilityTraits = box.header ? [.staticText, .header] : .staticText
        elements.append(element)
        for link in box.links {
            let linkElement = AnswerLinkElement(accessibilityContainer: self)
            linkElement.url = link.url
            linkElement.open = { [weak self] in self?.open($0) }
            linkElement.accessibilityLabel = link.spoken
            linkElement.accessibilityTraits = .link
            let union = link.touchAreas.reduce(CGRect.null) { $0.union($1) }
            linkElement.accessibilityFrameInContainerSpace = union.offsetBy(dx: box.frame.minX, dy: box.frame.minY)
            elements.append(linkElement)
        }
    }

    override var accessibilityElements: [Any]? {
        get {
            if let picking { return [picking] }
            guard let shown else { return elements }
            var all: [Any] = []
            var blockIndex = 0
            var textIndex = 0
            for piece in shown.pieces {
                switch piece {
                case let .text(box):
                    guard !box.spoken.isEmpty else { continue }
                    let count = 1 + box.links.count
                    all.append(contentsOf: elements[textIndex..<min(textIndex + count, elements.count)].map { $0 as Any })
                    textIndex += count
                case .code, .table, .drawing:
                    if blockIndex < blocks.count { all.append(blocks[blockIndex]) }
                    blockIndex += 1
                default:
                    continue
                }
            }
            return all
        }
        set {}
    }

    func frames(of words: PickedWords) -> [CGRect] {
        guard let shown else { return [] }
        let selection = AnswerSelection.make(shown)
        guard let range = words.shown(in: selection.string, written: shown.text) else { return [] }
        return selection.words.rects(of: range, scrolled: scrolled)
    }

    func point(at words: PickedWords?) {
        guard words != pointed else { return }
        pointed = words
        let old = pointers
        pointers = []
        if !old.isEmpty {
            CATransaction.begin()
            CATransaction.setCompletionBlock { MainActor.assumeIsolated { old.forEach { $0.removeFromSuperlayer() } } }
            old.forEach { $0.opacity = 0 }
            CATransaction.commit()
        }
        guard let words else { return }
        for rect in frames(of: words) where !rect.isNull && !rect.isEmpty {
            let mark = CALayer()
            mark.frame = rect
            mark.backgroundColor = UIColor(Color.hmReplyBar).resolvedColor(with: traitCollection).withAlphaComponent(DesignTokens.Chat.replyFlashOpacity).cgColor
            mark.zPosition = 1
            layer.addSublayer(mark)
            pointers.append(mark)
        }
    }

    func pressed(at touch: UITouch) -> PressedAnswer? {
        guard let shown else { return nil }
        return PressedAnswer(layout: shown, point: touch.location(in: self), scrolled: scrolled)
    }

    private var scrolled: [Int: CGFloat] {
        guard let shown else { return [:] }
        var scrolled: [Int: CGFloat] = [:]
        var blockIndex = 0
        for (index, piece) in shown.pieces.enumerated() {
            switch piece {
            case .code, .table, .drawing:
                if blockIndex < blocks.count, !(blocks[blockIndex] is AnswerDrawingView), let scroller = blocks[blockIndex].subviews.first(where: { $0 is UIScrollView }) as? UIScrollView {
                    scrolled[index] = scroller.contentOffset.x
                }
                blockIndex += 1
            default:
                continue
            }
        }
        return scrolled
    }

    private func link(at point: CGPoint) -> URL? {
        guard let shown else { return nil }
        for piece in shown.pieces {
            guard case let .text(box) = piece, box.frame.insetBy(dx: -4, dy: -4).contains(point) else { continue }
            let local = CGPoint(x: point.x - box.frame.minX, y: point.y - box.frame.minY)
            for link in box.links where link.touchAreas.contains(where: { $0.contains(local) }) {
                return link.url
            }
        }
        return nil
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer is UITapGestureRecognizer else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
        return picking == nil && link(at: gestureRecognizer.location(in: self)) != nil
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        if let url = link(at: recognizer.location(in: self)) { open(url) }
    }
}

@MainActor
final class AnswerCodeView: UIView, UIGestureRecognizerDelegate, HoldsStillWhenPulled {
    var copy: (String) -> Void = { _ in }
    var open: (OpenedCode) -> Void = { _ in }
    var menu: (String) -> MessageMenuActions? = { _ in nil }
    var board: () -> LiftBoard? = { nil }

    private let box: AnswerCodeBox
    private let button = UIButton(type: .system)
    private var opener: UIButton?
    private var copiedReset: Task<Void, Never>?

    init(box: AnswerCodeBox, palette: AnswerPalette, scale: CGFloat, key: String) {
        self.box = box
        super.init(frame: box.frame)
        layer.backgroundColor = palette.codeBackground
        layer.cornerRadius = DesignTokens.Chat.codeRadius
        layer.cornerCurve = .continuous
        clipsToBounds = true
        if let language = box.language {
            let label = AnswerPaintedLayer()
            label.frame = language.frame
            label.show(key: key + "#language", scale: scale) { AnswerPainter.image(for: language, palette: palette, scale: scale) }
            layer.addSublayer(label)
        }
        let scroller = UIScrollView(frame: CGRect(x: 0, y: box.header, width: box.frame.width, height: box.frame.height - box.header))
        scroller.showsHorizontalScrollIndicator = false
        scroller.showsVerticalScrollIndicator = false
        scroller.alwaysBounceHorizontal = false
        scroller.contentSize = CGSize(width: box.contentWidth, height: scroller.bounds.height)
        let code = AnswerPaintedLayer()
        code.frame = CGRect(x: box.code.frame.minX, y: 0, width: box.code.frame.width, height: box.code.frame.height)
        let codeBox = box.code
        code.show(key: key + "#code", scale: scale) { AnswerPainter.image(for: codeBox, palette: palette, scale: scale) }
        scroller.layer.addSublayer(code)
        addSubview(scroller)
        let side = DesignTokens.Size.minTapTarget
        button.frame = CGRect(x: box.frame.width - side - DesignTokens.Chat.codePadding + (side - DesignTokens.TypeScale.caption.size) / 2, y: 0, width: side, height: side)
        button.tintColor = UIColor(cgColor: palette.muted)
        button.setImage(MenuGlyph.copy.image(textStyle: .footnote), for: .normal)
        button.accessibilityLabel = L.text("chat.copyCode")
        button.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)
        addSubview(button)
        if box.isJSON {
            let opener = UIButton(type: .system)
            opener.frame = button.frame.offsetBy(dx: -side, dy: 0)
            opener.tintColor = button.tintColor
            opener.setImage(MenuGlyph.unfold.image(textStyle: .footnote), for: .normal)
            opener.accessibilityLabel = L.text("chat.openCode")
            opener.accessibilityIdentifier = "chat.openCode"
            opener.addTarget(self, action: #selector(openTapped), for: .touchUpInside)
            addSubview(opener)
            self.opener = opener
        }
        let press = LiftPressRecognizer(target: self, action: #selector(pressed(_:)))
        press.pressing = { [weak self] in self?.press($0) }
        press.ready = { [weak self, weak press] in
            guard let self, let press, let actions = self.menu(self.box.source) else { return }
            self.board()?.ready(self.lifted(by: press, actions))
        }
        press.minimumPressDuration = DesignTokens.Chat.liftPressSeconds
        press.delegate = self
        addGestureRecognizer(press)
        isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    private lazy var spokenCode: UIAccessibilityElement = {
        let code = UIAccessibilityElement(accessibilityContainer: self)
        code.accessibilityLabel = [box.language?.spoken, box.source].compactMap { $0 }.joined(separator: ", ")
        code.accessibilityTraits = .staticText
        return code
    }()

    override var accessibilityElements: [Any]? {
        get {
            spokenCode.accessibilityFrameInContainerSpace = CGRect(x: 0, y: box.header, width: bounds.width, height: bounds.height - box.header)
            spokenCode.accessibilityCustomActions = menu(box.source)?.entries.map { entry in
                UIAccessibilityCustomAction(name: entry.title) { _ in
                    entry.run()
                    return true
                }
            }
            return [spokenCode, opener, button].compactMap { $0 }
        }
        set {}
    }

    @objc private func openTapped() {
        open(OpenedCode(title: box.language?.spoken ?? "", text: box.source))
    }

    @objc private func copyTapped() {
        copy(box.source)
        Haptics.shared.report(.copied)
        button.setImage(MenuGlyph.copied.image(textStyle: .footnote), for: .normal)
        copiedReset?.cancel()
        copiedReset = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            self?.button.setImage(MenuGlyph.copy.image(textStyle: .footnote), for: .normal)
        }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        Haptics.shared.prepare(.messageLifted)
        return true
    }

    private var restingFrame: CGRect {
        let inParent = CGRect(x: center.x - bounds.width / 2, y: center.y - bounds.height / 2, width: bounds.width, height: bounds.height)
        return superview?.convert(inParent, to: nil) ?? inParent
    }

    private func press(_ down: Bool) {
        shrink(down)
        if !down { board()?.drop() }
    }

    private func shrink(_ pressing: Bool) {
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        let scale: CGFloat = pressing ? LiftPress.scale(of: bounds.size, shrink: DesignTokens.Chat.liftPressShrink) : 1
        let seconds: CGFloat = pressing ? DesignTokens.Chat.liftPressSeconds - DesignTokens.Chat.liftPressDelay : DesignTokens.Chat.liftCloseSeconds
        let delay: CGFloat = pressing ? DesignTokens.Chat.liftPressDelay : 0
        UIView.animate(withDuration: TimeInterval(seconds), delay: TimeInterval(delay), options: [.curveEaseOut, .allowUserInteraction, .beginFromCurrentState]) {
            self.transform = CGAffineTransform(scaleX: scale, y: scale)
        }
    }

    @objc private func pressed(_ press: UILongPressGestureRecognizer) {
        guard press.state == .began, let board = self.board(), let actions = menu(box.source) else { return }
        #if DEBUG
        LiftTiming.shared.pressed()
        #endif
        Haptics.shared.report(.messageLifted)
        board.raise(at: restingFrame) { lifted(by: press, actions) }
    }

    private func lifted(by press: UILongPressGestureRecognizer, _ actions: MessageMenuActions) -> LiftedMessage {
        let picture = UIGraphicsImageRenderer(bounds: bounds).image { _ in
            drawHierarchy(in: bounds, afterScreenUpdates: false)
        }
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous)
        let bubble = Image(uiImage: picture)
            .resizable()
            .clipShape(shape)
            .accessibilityLabel(Text(box.source))
        return LiftedMessage(bubble: AnyView(bubble), frame: restingFrame, pressedY: press.location(in: self).y, trailing: false, actions: actions, radius: DesignTokens.Chat.codeRadius)
    }
}

@MainActor
final class AnswerTableView: UIView, HoldsStillWhenPulled {
    private let box: AnswerTableBox

    init(box: AnswerTableBox, palette: AnswerPalette, scale: CGFloat, key: String) {
        self.box = box
        super.init(frame: box.frame)
        let content = AnswerPaintedLayer()
        content.frame = bounds
        content.show(key: key + "#table", scale: scale) { AnswerPainter.image(for: box, palette: palette, scale: scale) }
        layer.addSublayer(content)
        isAccessibilityElement = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    private lazy var spokenRows: [UIAccessibilityElement] = box.rows.map { row in
        let element = UIAccessibilityElement(accessibilityContainer: self)
        element.accessibilityLabel = row.spoken
        element.accessibilityTraits = row.header ? [.staticText, .header] : .staticText
        element.accessibilityFrameInContainerSpace = CGRect(x: 0, y: row.top, width: box.frame.width, height: row.height)
        return element
    }

    override var accessibilityElements: [Any]? {
        get { spokenRows }
        set {}
    }
}

extension AnswerStyle {
    @MainActor
    static func make(width: CGFloat, environment: EnvironmentValues, muted: Bool) -> AnswerStyle {
        let scale = max(environment.displayScale, 1)
        return AnswerStyle(
            width: (width * scale).rounded(.down) / scale,
            bodyScale: TextScale.ratio(for: environment.dynamicTypeSize, style: DesignTokens.TypeScale.answer.textStyle),
            smallScale: TextScale.ratio(for: environment.dynamicTypeSize, style: DesignTokens.TypeScale.secondary.textStyle),
            captionScale: TextScale.ratio(for: environment.dynamicTypeSize, style: DesignTokens.TypeScale.caption.textStyle),
            dark: environment.colorScheme == .dark,
            muted: muted,
            displayScale: scale,
            face: environment.chatFont
        )
    }

    @MainActor
    static func contentWidth(herWidth: CGFloat, dynamicType: DynamicTypeSize) -> CGFloat {
        herWidth - 2 * TextScale.ratio(for: dynamicType, style: .body) * DesignTokens.Chat.bubblePaddingX
    }
}

struct AnswerPicks {
    let quote: ((NSRange, String) -> Void)?
    let end: () -> Void
}

struct AnswerCanvas: UIViewRepresentable {
    let text: String
    let streaming: Bool
    let muted: Bool
    let width: CGFloat
    let copyCode: (String) -> Void
    let openCode: (OpenedCode) -> Void
    let codeMenu: (String) -> MessageMenuActions?
    let pickWord: (() -> Void)?
    let pointed: PickedWords?
    let picks: AnswerPicks?
    let drawings: DrawingSlots
    let showsLikeness: Bool
    let openDrawing: (OpenedDrawing) -> Void
    let revision: Int
    let ready: () -> Void

    func makeUIView(context: Context) -> AnswerView {
        let view = AnswerView()
        view.copyFile = context.environment.chatFilePreview
        view.showsLikeness = showsLikeness
        view.setContentHuggingPriority(.required, for: .vertical)
        return view
    }

    func updateUIView(_ view: AnswerView, context: Context) {
        let openURL = context.environment.openURL
        view.open = { openURL($0) }
        view.copyCode = copyCode
        view.openCode = openCode
        view.copyFile = context.environment.chatFilePreview
        view.openDrawing = openDrawing
        view.codeMenu = codeMenu
        view.liftBoard = context.environment.liftBoard
        view.ready = ready
        view.pickWord = pickWord
        view.point(at: pointed)
        if let picks {
            view.pick(quote: picks.quote, end: picks.end)
        } else {
            view.stopPicking()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: AnswerView, context: Context) -> CGSize? {
        var available = width
        if let offered = proposal.width, offered.isFinite, offered >= 1, offered < width - 0.5 {
            available = offered
        }
        let style = AnswerStyle.make(width: available, environment: context.environment, muted: muted)
        return uiView.layout(for: text, streaming: streaming, style: style, drawings: drawings).size
    }
}

struct AnswerBody: View {
    let text: String
    var streaming = false
    var muted = false
    let width: CGFloat
    var copyCode: (String) -> Void = { _ in }
    var codeMenu: (String) -> MessageMenuActions? = { _ in nil }
    var pickWord: (() -> Void)?
    var pointed: PickedWords?
    var picks: AnswerPicks?
    var drawings: [String: MessageFile] = [:]
    var showsLikeness = false
    var openFile: (MessageFile) -> Void = { _ in }
    @State private var revision = 0
    @State private var opened: OpenedCode?
    @State private var zoomed: OpenedDrawing?
    @Environment(\.chatFilePreview) private var copy

    var body: some View {
        AnswerCanvas(text: text, streaming: streaming, muted: muted, width: width, copyCode: copyCode, openCode: { opened = $0 }, codeMenu: codeMenu, pickWord: pickWord, pointed: pointed, picks: picks, drawings: DrawingSlots.make(for: text, streaming: streaming, files: drawings, width: width), showsLikeness: showsLikeness, openDrawing: open, revision: revision) {
            revision &+= 1
        }
        .sheet(item: $opened) { code in
            ContentPage(code.title, text: code.text) { opened = nil }
        }
        .fullScreenCover(item: $zoomed) { drawing in
            DrawingFullScreen(file: drawing.file, caption: drawing.caption, copy: copy)
        }
    }

    private func open(_ drawing: OpenedDrawing) {
        if drawing.file.playsInWebView || drawing.file.isVectorPicture { zoomed = drawing } else { openFile(drawing.file) }
    }
}
#endif
