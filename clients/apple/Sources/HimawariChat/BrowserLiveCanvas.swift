import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

struct BrowserLiveCanvas {
    enum Action: Equatable {
        case tap(x: Double, y: Double)
        case press(BrowserLivePress, x: Double, y: Double)
        case scroll(x: Double, y: Double, dx: Double, dy: Double)
        case text(String)
        case key(BrowserLiveKey)
    }

    let frame: BrowserLiveFrame
    let driving: Bool
    let zoom: BrowserLiveModel.Zoom?
    let typing: Bool
    let ask: BrowserLiveAsk?
    let place: @MainActor (BrowserLiveAnchor) -> Void
    let label: String
    let act: (Action) -> Void

    @MainActor
    private func locate(since last: inout String?, _ shown: @MainActor (BrowserLiveBox?) -> CGRect) {
        guard ask?.id != last else { return }
        last = ask?.id
        guard let ask, !ask.isDialog else { return }
        let anchor = BrowserLiveAnchor(ask: ask.id, rect: shown(ask.box))
        Task { place(anchor) }
    }

    static func scale(of page: CGSize, in room: CGSize) -> CGFloat {
        let actualSize: CGFloat = 1
        return min(room.width / page.width, max(room.height / page.height, actualSize))
    }

    static func margins(around content: CGSize, in bounds: CGSize, fromTheTop: Bool) -> Margins {
        Margins(
            side: max(0, (bounds.width - content.width) / 2),
            top: fromTheTop ? 0 : max(0, (bounds.height - content.height) / 2)
        )
    }

    struct Margins: Equatable {
        let side: CGFloat
        let top: CGFloat
    }

    static func shown(_ box: CGRect?, in bounds: CGRect) -> CGRect {
        let point = CGSize(width: DesignTokens.Chat.liveSpotPadding, height: DesignTokens.Chat.liveSpotPadding)
        guard let box else { return CGRect(origin: CGPoint(x: bounds.midX, y: bounds.midY), size: point) }
        let x = min(max(box.minX, bounds.minX), max(bounds.minX, bounds.maxX - 1))
        let y = min(max(box.minY, bounds.minY), max(bounds.minY, bounds.maxY - 1))
        return CGRect(x: x, y: y, width: max(1, min(box.maxX, bounds.maxX) - x), height: max(1, min(box.maxY, bounds.maxY) - y))
    }
}

#if canImport(UIKit)
extension BrowserLiveCanvas: UIViewRepresentable {
    func makeUIView(context: Context) -> BrowserLivePageView {
        BrowserLivePageView()
    }

    func updateUIView(_ view: BrowserLivePageView, context: Context) {
        view.act = act
        view.driving = driving
        view.accessibilityLabel = label
        view.show(frame)
        if let zoom, zoom.serial != view.zoomSerial {
            view.zoomSerial = zoom.serial
            view.aim(at: zoom.box)
        }
        view.setTyping(typing && driving)
        locate(since: &view.askShown, view.shown)
    }
}

final class BrowserLivePageView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    var act: (BrowserLiveCanvas.Action) -> Void = { _ in }
    var driving = false
    var zoomSerial = 0
    var askShown: String?

    private let scroll = UIScrollView()
    private let picture = UIImageView()
    private let keys = BrowserLiveKeys()
    private let twoFingers = UIPanGestureRecognizer()
    private let drag = BrowserLiveDrag()
    private let doubleTap = UITapGestureRecognizer()
    private var room = CGSize.zero
    private var movesPicture = false
    private var pageSize = CGSize.zero
    private var target: BrowserLiveBox?
    private var waiting: BrowserLiveBox?
    private var lastPan = CGPoint.zero
    private var wantsKeys = false

    init() {
        super.init(frame: .zero)
        scroll.delegate = self
        scroll.bounces = false
        scroll.bouncesZoom = true
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.delaysContentTouches = false
        scroll.panGestureRecognizer.isEnabled = false
        addSubview(scroll)
        picture.isUserInteractionEnabled = true
        scroll.addSubview(picture)
        keys.onText = { [weak self] text in self?.act(.text(text)) }
        keys.onKey = { [weak self] key in self?.act(.key(key)) }
        addSubview(keys)

        doubleTap.addTarget(self, action: #selector(doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.require(toFail: doubleTap)
        drag.addTarget(self, action: #selector(dragged(_:)))
        drag.maximumNumberOfTouches = 1
        twoFingers.addTarget(self, action: #selector(panned(_:)))
        twoFingers.minimumNumberOfTouches = 2
        twoFingers.maximumNumberOfTouches = 2
        twoFingers.delegate = self
        for recognizer in [doubleTap, tap, drag, twoFingers] { scroll.addGestureRecognizer(recognizer) }

        isAccessibilityElement = true
        accessibilityTraits = .allowsDirectInteraction
        accessibilityIdentifier = "browser.live.page"
    }

    required init?(coder: NSCoder) {
        fatalError()
    }

    #if DEBUG
    override var accessibilityValue: String? {
        get { E2ETiming.enabled ? whatFingersReach : super.accessibilityValue }
        set { super.accessibilityValue = newValue }
    }

    private var whatFingersReach: String {
        let middle = convert(CGPoint(x: bounds.midX, y: bounds.midY), to: nil)
        let reached = window?.hitTest(middle, with: nil)
        let mine = reached?.isDescendant(of: self) == true
        var above: [String] = []
        var view = reached
        while let each = view, above.count < 6 {
            above.append(String(String(describing: type(of: each)).prefix(40)))
            view = each.superview
        }
        return "middle=\(middle) mine=\(mine) reached=\(above.joined(separator: "<")) touches=\(drag.touches) taps=\(drag.taps) drags=\(drag.drags) driving=\(driving) \(BrowserLiveSends.shared.summary)"
    }
    #endif

    override func layoutSubviews() {
        super.layoutSubviews()
        guard scroll.frame != bounds else { return }
        scroll.frame = bounds
        room = CGSize(width: bounds.width, height: bounds.width == room.width ? max(room.height, bounds.height) : bounds.height)
        fit()
        if keys.isFirstResponder, let target { aim(at: target) }
    }

    func show(_ frame: BrowserLiveFrame) {
        if let image = UIImage(data: frame.image) { picture.image = image }
        let size = CGSize(width: frame.width, height: frame.height)
        guard size != pageSize else { return }
        pageSize = size
        fit()
    }

    func setTyping(_ on: Bool) {
        guard on != wantsKeys, window != nil else { return }
        wantsKeys = on
        if on {
            keys.becomeFirstResponder()
        } else {
            keys.resignFirstResponder()
        }
    }

    func aim(at box: BrowserLiveBox) {
        target = box
        let base = picture.bounds.size
        guard base.width > 0, base.height > 0, scroll.bounds.width > 0, scroll.bounds.height > 0 else {
            waiting = box
            return
        }
        let spot = rect(box)
        if readable {
            keepInSight(spot)
            return
        }
        let padding = DesignTokens.Chat.liveSpotPadding
        let fitting = min((scroll.bounds.width - padding * 2) / spot.width, (scroll.bounds.height - padding * 2) / spot.height)
        let scale = min(max(fitting, scroll.minimumZoomScale), scroll.maximumZoomScale)
        animate {
            self.scroll.zoomScale = scale
            self.center()
            let middle = CGPoint(
                x: spot.midX * scale - self.scroll.bounds.width / 2,
                y: spot.midY * scale - self.scroll.bounds.height / 2
            )
            self.reach(middle)
            self.scroll.contentOffset = self.clamped(middle)
        }
    }

    private var readable: Bool {
        pageSize.width > 0 && picture.bounds.width.rounded(.up) >= pageSize.width
    }

    private func keepInSight(_ spot: CGRect) {
        let scale = scroll.zoomScale
        let padding = DesignTokens.Chat.liveSpotPadding
        let wanted = CGRect(x: spot.minX * scale, y: spot.minY * scale, width: spot.width * scale, height: spot.height * scale).insetBy(dx: -padding, dy: -padding)
        let seen = CGRect(origin: scroll.contentOffset, size: scroll.bounds.size)
        guard !seen.contains(wanted) else { return }
        let x = seen.minX > wanted.minX || wanted.width > seen.width ? wanted.minX : max(seen.minX, wanted.maxX - seen.width)
        let y = seen.minY > wanted.minY || wanted.height > seen.height ? wanted.minY : max(seen.minY, wanted.maxY - seen.height)
        animate { self.scroll.contentOffset = self.clamped(CGPoint(x: x, y: y)) }
    }

    private func reach(_ offset: CGPoint) {
        var inset = scroll.contentInset
        let size = scroll.contentSize
        inset.left += max(0, -inset.left - offset.x)
        inset.top += max(0, -inset.top - offset.y)
        inset.right += max(0, offset.x + scroll.bounds.width - size.width - inset.right)
        inset.bottom += max(0, offset.y + scroll.bounds.height - size.height - inset.bottom)
        scroll.contentInset = inset
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        picture
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        center()
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        gestureRecognizer === twoFingers && other === scroll.pinchGestureRecognizer
    }

    private func fit() {
        guard bounds.width > 0, bounds.height > 0, pageSize.width > 0, pageSize.height > 0 else { return }
        let scale = BrowserLiveCanvas.scale(of: pageSize, in: room)
        let kept = scroll.zoomScale
        scroll.zoomScale = 1
        picture.frame = CGRect(origin: .zero, size: CGSize(width: pageSize.width * scale, height: pageSize.height * scale))
        scroll.contentSize = picture.frame.size
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = max(1, DesignTokens.Chat.livePointsPerPagePixel / scale)
        doubleTap.isEnabled = !readable
        scroll.zoomScale = min(max(kept, 1), scroll.maximumZoomScale)
        center()
        scroll.contentOffset = clamped(scroll.contentOffset)
        if let waiting {
            self.waiting = nil
            aim(at: waiting)
        }
    }

    private func center() {
        let margins = BrowserLiveCanvas.margins(around: picture.frame.size, in: scroll.bounds.size, fromTheTop: readable)
        scroll.contentInset = UIEdgeInsets(top: margins.top, left: margins.side, bottom: margins.top, right: margins.side)
    }

    private func clamped(_ offset: CGPoint) -> CGPoint {
        let inset = scroll.contentInset
        let size = scroll.contentSize
        let low = CGPoint(x: -inset.left, y: -inset.top)
        let high = CGPoint(
            x: max(low.x, size.width - scroll.bounds.width + inset.right),
            y: max(low.y, size.height - scroll.bounds.height + inset.bottom)
        )
        return CGPoint(x: min(max(offset.x, low.x), high.x), y: min(max(offset.y, low.y), high.y))
    }

    private func rect(_ box: BrowserLiveBox) -> CGRect {
        let base = picture.bounds.size
        return CGRect(x: box.x * base.width, y: box.y * base.height, width: max(box.width * base.width, 1), height: max(box.height * base.height, 1))
    }

    func shown(_ box: BrowserLiveBox?) -> CGRect {
        BrowserLiveCanvas.shown(box.map { picture.convert(rect($0), to: self) }, in: bounds)
    }

    private func share(_ point: CGPoint) -> (x: Double, y: Double)? {
        let base = picture.bounds.size
        guard base.width > 0, base.height > 0 else { return nil }
        return (Double(point.x / base.width), Double(point.y / base.height))
    }

    private func animate(_ change: @escaping () -> Void) {
        if UIAccessibility.isReduceMotionEnabled {
            change()
        } else {
            UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut, .allowUserInteraction], animations: change)
        }
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        drag.taps += 1
        guard let point = share(recognizer.location(in: picture)), (0...1).contains(point.x), (0...1).contains(point.y) else { return }
        if wantsKeys, !keys.isFirstResponder { keys.becomeFirstResponder() }
        act(.tap(x: point.x, y: point.y))
    }

    @objc private func doubleTapped(_ recognizer: UITapGestureRecognizer) {
        if scroll.zoomScale > scroll.minimumZoomScale * 1.05 {
            animate {
                self.scroll.zoomScale = self.scroll.minimumZoomScale
                self.center()
            }
            return
        }
        let point = recognizer.location(in: picture)
        if let target, rect(target).contains(point) {
            aim(at: target)
            return
        }
        let scale = min(scroll.maximumZoomScale, DesignTokens.Chat.liveDoubleTapZoom)
        let size = CGSize(width: scroll.bounds.width / scale, height: scroll.bounds.height / scale)
        scroll.zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: !UIAccessibility.isReduceMotionEnabled)
    }

    private func hides(more moved: CGPoint) -> Bool {
        guard scroll.zoomScale <= scroll.minimumZoomScale, abs(moved.y) > abs(moved.x) else { return false }
        let offset = scroll.contentOffset
        return clamped(CGPoint(x: offset.x, y: offset.y - moved.y)).y != offset.y
    }

    @objc private func dragged(_ recognizer: BrowserLiveDrag) {
        if recognizer.state == .began {
            drag.drags += 1
            movesPicture = hides(more: recognizer.translation(in: self))
        }
        if movesPicture {
            panned(recognizer)
            return
        }
        let now = recognizer.location(in: picture)
        switch recognizer.state {
        case .began:
            press(.down, picture.convert(recognizer.touchedInWindow, from: nil))
            press(.move, now)
        case .changed:
            press(.move, now)
        case .ended, .cancelled, .failed:
            press(.up, now)
        default:
            break
        }
    }

    private func press(_ phase: BrowserLivePress, _ point: CGPoint) {
        guard let point = share(point) else { return }
        act(.press(phase, x: point.x, y: point.y))
    }

    @objc private func panned(_ recognizer: UIPanGestureRecognizer) {
        let moved = recognizer.translation(in: self)
        if recognizer.state == .began { lastPan = .zero }
        guard recognizer.state == .began || recognizer.state == .changed else { return }
        let delta = CGPoint(x: moved.x - lastPan.x, y: moved.y - lastPan.y)
        lastPan = moved
        let pinch = scroll.pinchGestureRecognizer?.state
        guard pinch != .began, pinch != .changed else { return }
        let wanted = CGPoint(x: scroll.contentOffset.x - delta.x, y: scroll.contentOffset.y - delta.y)
        let reached = clamped(wanted)
        scroll.contentOffset = reached
        let over = CGPoint(x: wanted.x - reached.x, y: wanted.y - reached.y)
        let shown = picture.frame.size
        guard driving || recognizer !== twoFingers, over != .zero, shown.width > 0, shown.height > 0,
              let at = share(recognizer.location(in: picture))
        else { return }
        act(.scroll(x: at.x, y: at.y, dx: Double(over.x / shown.width), dy: Double(over.y / shown.height)))
    }
}

final class BrowserLiveDrag: UIPanGestureRecognizer {
    private(set) var touchedInWindow = CGPoint.zero
    private(set) var touches = 0
    var taps = 0
    var drags = 0

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        self.touches += 1
        if numberOfTouches == 0, let touch = touches.first { touchedInWindow = touch.location(in: nil) }
        super.touchesBegan(touches, with: event)
    }
}

final class BrowserLiveKeys: UITextField, UITextFieldDelegate {
    var onText: (String) -> Void = { _ in }
    var onKey: (BrowserLiveKey) -> Void = { _ in }

    init() {
        super.init(frame: .zero)
        delegate = self
        alpha = 0
        tintColor = .clear
        autocorrectionType = .no
        autocapitalizationType = .none
        spellCheckingType = .no
        smartQuotesType = .no
        smartDashesType = .no
        smartInsertDeleteType = .no
        isAccessibilityElement = false
        addTarget(self, action: #selector(changed), for: .editingChanged)
    }

    required init?(coder: NSCoder) {
        fatalError()
    }

    override func deleteBackward() {
        if text?.isEmpty ?? true {
            onKey(.backspace)
        } else {
            super.deleteBackward()
        }
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        send()
        onKey(.enter)
        return false
    }

    @objc private func changed() {
        send()
    }

    private func send() {
        guard markedTextRange == nil, let typed = text, !typed.isEmpty else { return }
        text = ""
        onText(typed)
    }
}
#elseif canImport(AppKit)
extension BrowserLiveCanvas: NSViewRepresentable {
    func makeNSView(context: Context) -> BrowserLiveMacPage {
        BrowserLiveMacPage()
    }

    func updateNSView(_ view: BrowserLiveMacPage, context: Context) {
        view.act = act
        view.setAccessibilityLabel(label)
        view.show(frame)
        locate(since: &view.askShown, view.shown)
    }
}

final class BrowserLiveMacPage: NSView {
    var act: (BrowserLiveCanvas.Action) -> Void = { _ in }
    var askShown: String?

    private let picture = NSImageView()
    private var pageSize = CGSize.zero

    override var isFlipped: Bool { true }

    init() {
        super.init(frame: .zero)
        picture.imageScaling = .scaleProportionallyUpOrDown
        picture.isEditable = false
        addSubview(picture)
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
        setAccessibilityIdentifier("browser.live.page")
    }

    required init?(coder: NSCoder) {
        fatalError()
    }

    override func layout() {
        super.layout()
        picture.frame = bounds
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        frame.contains(point) ? self : nil
    }

    func show(_ frame: BrowserLiveFrame) {
        if let image = NSImage(data: frame.image) { picture.image = image }
        pageSize = CGSize(width: frame.width, height: frame.height)
    }

    override func mouseDown(with event: NSEvent) {
        press(.down, event)
    }

    override func mouseDragged(with event: NSEvent) {
        press(.move, event)
    }

    override func mouseUp(with event: NSEvent) {
        press(.up, event)
    }

    override func scrollWheel(with event: NSEvent) {
        let shown = fitted()
        guard shown.width > 0, shown.height > 0, let at = share(event) else { return }
        act(.scroll(x: at.x, y: at.y, dx: Double(-event.scrollingDeltaX / shown.width), dy: Double(-event.scrollingDeltaY / shown.height)))
    }

    private func press(_ phase: BrowserLivePress, _ event: NSEvent) {
        guard let at = share(event) else { return }
        act(.press(phase, x: at.x, y: at.y))
    }

    private func fitted() -> CGRect {
        guard pageSize.width > 0, pageSize.height > 0, bounds.width > 0, bounds.height > 0 else { return .zero }
        let scale = min(bounds.width / pageSize.width, bounds.height / pageSize.height)
        let size = CGSize(width: pageSize.width * scale, height: pageSize.height * scale)
        return CGRect(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    func shown(_ box: BrowserLiveBox?) -> CGRect {
        let page = fitted()
        let place = box.map {
            CGRect(x: page.minX + $0.x * page.width, y: page.minY + $0.y * page.height, width: $0.width * page.width, height: $0.height * page.height)
        }
        return BrowserLiveCanvas.shown(place, in: bounds)
    }

    private func share(_ event: NSEvent) -> (x: Double, y: Double)? {
        let shown = fitted()
        guard shown.width > 0, shown.height > 0 else { return nil }
        let point = convert(event.locationInWindow, from: nil)
        return (Double((point.x - shown.minX) / shown.width), Double((point.y - shown.minY) / shown.height))
    }
}
#endif
