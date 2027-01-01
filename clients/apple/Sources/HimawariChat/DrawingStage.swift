import HimawariCore
import HimawariDesign
import Observation
import SwiftUI
import WebKit

#if os(iOS)
import UIKit
typealias DrawingPlatformView = UIView
typealias DrawingPicture = UIImage
#else
import AppKit
typealias DrawingPlatformView = NSView
typealias DrawingPicture = NSImage
#endif

typealias DrawingCopy = @MainActor @Sendable (_ file: MessageFile) async -> URL?

@MainActor
@Observable
final class DrawnFile {
    enum Phase: Equatable {
        case waiting
        case live
        case still
        case failed
        case unreachable
    }

    var phase = Phase.waiting
    private(set) var fits: [Int: DrawingFit] = [:]

    func height(width: CGFloat) -> CGFloat {
        CGFloat(fits[Int(width)]?.height ?? Double(Self.start(width)))
    }

    func isCut(width: CGFloat) -> Bool {
        fits[Int(width)]?.isCut ?? false
    }

    func measured(content: CGFloat, frame: CGFloat, width: CGFloat) {
        var fit = fits[Int(width)] ?? DrawingFit(start: Double(Self.start(width)), tallest: Double((width * DesignTokens.Chat.drawingTallest).rounded()))
        let before = fit
        fit.measured(content: Double(content), frame: Double(frame))
        if fit != before { fits[Int(width)] = fit }
    }

    static func start(_ width: CGFloat) -> CGFloat {
        (width * DesignTokens.Chat.drawingStart).rounded()
    }
}

@MainActor
final class DrawingStage {
    static let shared = DrawingStage()
    static let liveAtOnce = 3

    private struct Seat {
        weak var host: DrawingHost?
    }

    private static let crashesAllowed = 1
    private static let longestWait: Duration = .seconds(30)

    private var files: [String: DrawnFile] = [:]
    private var lives: [String: LiveDrawing] = [:]
    private var hosts: [String: [Seat]] = [:]
    private var opening: [String: Task<Void, Never>] = [:]
    private var crashes: [String: Int] = [:]
    private var seats: DrawingSeats
    private let stills: NSCache<NSString, DrawingPicture> = {
        let cache = NSCache<NSString, DrawingPicture>()
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    init(liveAtOnce: Int = DrawingStage.liveAtOnce) {
        seats = DrawingSeats(limit: liveAtOnce)
        #if os(iOS)
        NotificationCenter.default.addObserver(self, selector: #selector(memoryIsShort), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        #endif
    }

    #if DEBUG
    var livePages: [WKWebView] { lives.values.map(\.web) }

    func setLiveAtOnce(_ limit: Int) {
        guard seats.limit != limit else { return }
        for id in Array(lives.keys) { retire(id) }
        seats = DrawingSeats(limit: limit)
    }
    #endif

    func drawn(_ file: MessageFile) -> DrawnFile {
        if let known = files[file.fileId] { return known }
        let made = DrawnFile()
        files[file.fileId] = made
        return made
    }

    func draws(_ file: MessageFile) -> Bool {
        switch drawn(file).phase {
        case .failed, .unreachable: false
        case .waiting, .live, .still: true
        }
    }

    func tryUnreachableAgain() {
        for file in files.values where file.phase == .unreachable { file.phase = .waiting }
    }

    func still(_ file: MessageFile) -> DrawingPicture? {
        stills.object(forKey: file.fileId as NSString)
    }

    func picture(of file: MessageFile, copy: DrawingCopy?, width: CGFloat) async {
        let drawn = drawn(file)
        guard let url = await copy?(file) else {
            drawn.phase = .unreachable
            return
        }
        guard let picture = await Self.decoded(url) else {
            drawn.phase = .failed
            return
        }
        let image = picture.image
        let shown = min(width, CGFloat(image.width))
        drawn.measured(content: max(shown * CGFloat(image.height) / CGFloat(image.width), DesignTokens.Size.minTapTarget), frame: Self.start(width), width: width)
        keep(DrawingPicture(drawing: image), cost: image.bytesPerRow * image.height, for: file.fileId)
        drawn.phase = .still
    }

    func enter(_ host: DrawingHost) {
        let id = host.file.fileId
        hosts[id] = staying(id, without: host) + [Seat(host: host)]
        if let live = lives[id] {
            host.hold(live.web)
            _ = sit(id)
            if !live.checked {
                watch(live, id: id)
                if live.loaded { live.countFrames() }
            }
        } else if host.fillsScreen || drawn(host.file).phase != .still || still(host.file) == nil || onScreen.subtracting([id]).count < seats.limit {
            open(host)
        }
    }

    func leave(_ host: DrawingHost) {
        let id = host.file.fileId
        let left = staying(id, without: host)
        hosts[id] = left.isEmpty ? nil : left
        guard let live = lives[id], live.web.superview === host else { return }
        if let next = left.last?.host {
            next.hold(live.web)
        } else {
            live.web.removeFromSuperview()
        }
    }

    func wake(_ file: MessageFile) {
        if let host = hosts[file.fileId]?.last?.host, lives[file.fileId] == nil { open(host) }
    }

    func rested() {
        let seen = onScreen
        for id in seen where lives[id] == nil {
            guard let phase = files[id]?.phase, phase == .waiting || (phase == .still && seen.count <= seats.limit) else { continue }
            if let host = hosts[id]?.last(where: { $0.host?.isSeen == true })?.host { open(host) }
        }
    }

    #if os(iOS)
    func likeness(of file: MessageFile) -> UIView? {
        lives[file.fileId]?.web.snapshotView(afterScreenUpdates: false)
    }

    @objc private func memoryIsShort() {
        for id in seats.away(from: onScreen) { retire(id) }
    }
    #endif

    private var onScreen: Set<String> {
        Set(hosts.filter { $0.value.contains { $0.host?.isSeen == true } }.keys)
    }

    private func staying(_ id: String, without host: DrawingHost) -> [Seat] {
        (hosts[id] ?? []).filter { $0.host != nil && $0.host !== host }
    }

    private func open(_ host: DrawingHost) {
        let file = host.file
        let id = file.fileId
        let copy = host.copy
        guard opening[id] == nil else { return }
        opening[id] = Task { [weak self] in
            await self?.load(file, copy: copy)
            self?.opening[id] = nil
        }
    }

    private func load(_ file: MessageFile, copy: DrawingCopy?) async {
        let id = file.fileId
        let drawn = drawn(file)
        guard let url = await copy?(file) else {
            drawn.phase = .unreachable
            return
        }
        guard let page = await DrawingPage.read(url, isVector: file.isVectorPicture) else {
            drawn.phase = .failed
            return
        }
        guard let rules = await DrawingRules.shared.blockingEveryLoad() else {
            drawn.phase = .unreachable
            return
        }
        #if os(iOS)
        while AnswerPainter.moving { try? await Task.sleep(for: .milliseconds(80)) }
        #endif
        while lives[id] == nil, hosts[id]?.last?.host != nil, !sit(id) { try? await Task.sleep(for: .milliseconds(80)) }
        guard lives[id] == nil, let host = hosts[id]?.last?.host else { return }
        let live = LiveDrawing(id: id, page: page, rules: rules)
        live.told = { [weak self, weak live] in self?.hear($0, from: live, drawn: drawn) }
        lives[id] = live
        host.hold(live.web)
        live.load()
        watch(live, id: id)
    }

    private func sit(_ id: String) -> Bool {
        switch seats.sit(id, onScreen: onScreen.union([id]), pictured: Set(lives.filter(\.value.checked).keys)) {
        case .free: return true
        case .wait: return false
        case let .takes(from):
            retire(from)
            return true
        }
    }

    private func watch(_ live: LiveDrawing, id: String) {
        live.watching?.cancel()
        live.watching = Task { [weak self, weak live] in
            try? await Task.sleep(for: Self.longestWait)
            guard !Task.isCancelled, let self, let live, self.lives[id] === live, !live.checked, live.web.window != nil else { return }
            self.drop(id)
            self.files[id]?.phase = .unreachable
        }
    }

    private func hear(_ news: LiveDrawing.News, from live: LiveDrawing?, drawn: DrawnFile) {
        guard let live, lives[live.id] === live else { return }
        switch news {
        case .loaded:
            drawn.phase = .live
            live.countFrames()
        case let .shown(frames):
            check(live, after: frames)
        case let .measured(content, width):
            guard let host = live.web.superview as? DrawingHost, !host.fillsScreen, width > 0 else { return }
            let scale = live.web.bounds.width / width
            drawn.measured(content: content * scale, frame: live.web.bounds.height, width: live.web.bounds.width)
        case .failed:
            fail(live.id)
        case .crashed:
            crashes[live.id, default: 0] += 1
            guard crashes[live.id, default: 0] <= Self.crashesAllowed else { return fail(live.id) }
            drop(live.id)
            drawn.phase = .waiting
            if let host = hosts[live.id]?.last?.host { open(host) }
        }
    }

    private func check(_ live: LiveDrawing, after frames: Int) {
        guard !live.checked else { return }
        let id = live.id
        Task { [weak self, weak live] in
            guard let live, let picture = await live.picture() else { return }
            guard let self, self.lives[id] === live, !live.checked, live.web.window != nil else { return }
            if !Self.isBlank(picture) {
                live.checked = true
                self.keep(picture, cost: Self.bytes(of: picture), for: id)
            } else if frames >= DrawingPage.framesBeforeBlank {
                self.fail(id)
            }
        }
    }

    private func retire(_ id: String) {
        drop(id)
        files[id]?.phase = stills.object(forKey: id as NSString) == nil ? .waiting : .still
    }

    private func fail(_ id: String) {
        drop(id)
        files[id]?.phase = .failed
    }

    private func drop(_ id: String) {
        guard let live = lives.removeValue(forKey: id) else { return }
        seats.leave(id)
        live.close()
    }

    private func keep(_ picture: DrawingPicture, cost: Int, for id: String) {
        stills.setObject(picture, forKey: id as NSString, cost: cost)
    }

    private static func start(_ width: CGFloat) -> CGFloat { DrawnFile.start(width) }

    private static func bytes(of picture: DrawingPicture) -> Int {
        picture.drawn.map { $0.bytesPerRow * $0.height } ?? 0
    }

    private static func isBlank(_ picture: DrawingPicture) -> Bool {
        guard let image = picture.drawn else { return true }
        let side = 64
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let painted = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                  let context = CGContext(data: buffer.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        return !painted || BlankPicture.isBlank(pixels, bytesPerPixel: 4)
    }

    @concurrent
    private static func decoded(_ url: URL) async -> DecodedPicture? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return ImageDownsampling.picture(data)
    }
}

extension DrawingPicture {
    convenience init(drawing image: CGImage) {
        #if os(iOS)
        self.init(cgImage: image)
        #else
        self.init(cgImage: image, size: NSSize(width: image.width, height: image.height))
        #endif
    }

    var drawn: CGImage? {
        #if os(iOS)
        cgImage
        #else
        cgImage(forProposedRect: nil, context: nil, hints: nil)
        #endif
    }
}

@MainActor
private final class DrawingRules {
    static let shared = DrawingRules()
    private var compiled: WKContentRuleList?
    private var compiling: Task<WKContentRuleList?, Never>?

    func blockingEveryLoad() async -> WKContentRuleList? {
        if let compiled { return compiled }
        let work = compiling ?? Task {
            try? await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "himawari.drawing", encodedContentRuleList: DrawingPage.blockedLoads)
        }
        compiling = work
        compiled = await work.value
        compiling = nil
        return compiled
    }
}

@MainActor
final class LiveDrawing: NSObject, WKNavigationDelegate {
    enum News {
        case loaded
        case measured(content: CGFloat, width: CGFloat)
        case shown(frames: Int)
        case failed
        case crashed
    }

    let id: String
    let web: WKWebView
    var told: (News) -> Void = { _ in }
    var checked = false
    var watching: Task<Void, Never>?
    private(set) var loaded = false
    private let page: DrawingPage
    private let address: URL?

    init(id: String, page: DrawingPage, rules: WKContentRuleList) {
        self.id = id
        self.page = page
        address = URL(string: "\(DrawingPage.scheme)://page/")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        #if os(iOS)
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        configuration.allowsInlineMediaPlayback = true
        configuration.dataDetectorTypes = []
        #endif
        let scripts = configuration.userContentController
        scripts.add(rules)
        scripts.addUserScript(WKUserScript(source: DrawingPage.closeOtherWaysOut, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        scripts.addUserScript(WKUserScript(source: PageScripts.ensureViewport, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        scripts.addUserScript(WKUserScript(source: DrawingPage.fitVectors, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        scripts.addUserScript(WKUserScript(source: DrawingPage.tellHeight, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        scripts.addUserScript(WKUserScript(source: DrawingPage.tellFrames, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        let door = DrawingDoor()
        configuration.setURLSchemeHandler(door, forURLScheme: DrawingPage.scheme)
        web = DrawingWebView(frame: .zero, configuration: configuration)
        super.init()
        door.handler = self
        scripts.add(door, contentWorld: .defaultClient, name: DrawingPage.messages)
        web.navigationDelegate = self
        web.allowsLinkPreview = false
        #if os(iOS)
        web.scrollView.contentInsetAdjustmentBehavior = .never
        #endif
    }

    func load() {
        guard let address else { return told(.failed) }
        web.load(URLRequest(url: address))
    }

    func close() {
        watching?.cancel()
        told = { _ in }
        web.stopLoading()
        web.navigationDelegate = nil
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        web.configuration.userContentController.removeAllUserScripts()
        web.removeFromSuperview()
    }

    func countFrames() {
        web.evaluateJavaScript(DrawingPage.countFrames, in: nil, in: .defaultClient)
    }

    func picture() async -> DrawingPicture? {
        try? await web.takeSnapshot(configuration: nil)
    }

    fileprivate func answer(_ task: any WKURLSchemeTask) {
        guard let url = task.request.url, url == address, let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: page.headers) else {
            return task.didFailWithError(URLError(.resourceUnavailable))
        }
        task.didReceive(response)
        task.didReceive(page.body)
        task.didFinish()
    }

    fileprivate func hear(_ body: Any) {
        if let frames = (body as? [String: Any])?["frames"] as? Int { return told(.shown(frames: frames)) }
        guard let size = body as? [String: Any], let content = size["content"] as? Double, let width = size["width"] as? Double else { return }
        told(.measured(content: CGFloat(content), width: CGFloat(width)))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let scheme = action.request.url?.scheme?.lowercased()
        let stays = scheme == DrawingPage.scheme || (action.targetFrame?.isMainFrame == false && ["about", "data", "blob"].contains(scheme))
        decisionHandler(stays ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        told(.loaded)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        told(.failed)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        told(.failed)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        told(.crashed)
    }
}

private final class DrawingWebView: WKWebView {
    #if os(macOS)
    override func scrollWheel(with event: NSEvent) {
        nextResponder?.scrollWheel(with: event)
    }
    #endif
}

@MainActor
private final class DrawingDoor: NSObject, WKURLSchemeHandler, WKScriptMessageHandler {
    weak var handler: LiveDrawing?

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let handler else { return task.didFailWithError(URLError(.cancelled)) }
        handler.answer(task)
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        handler?.hear(message.body)
    }
}

final class DrawingHost: DrawingPlatformView {
    let file: MessageFile
    let copy: DrawingCopy?
    let fillsScreen: Bool

    init(file: MessageFile, copy: DrawingCopy?, fillsScreen: Bool) {
        self.file = file
        self.copy = copy
        self.fillsScreen = fillsScreen
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    var isSeen: Bool {
        guard let window else { return false }
        #if os(iOS)
        let hidden = sequence(first: self as UIView, next: \.superview).contains { $0.isHidden }
        return !hidden && convert(bounds, to: window).intersects(window.bounds)
        #else
        return !isHiddenOrHasHiddenAncestor && !visibleRect.isEmpty
        #endif
    }

    func hold(_ web: WKWebView) {
        web.translatesAutoresizingMaskIntoConstraints = true
        web.frame = bounds
        addSubview(web)
        #if os(iOS)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.scrollView.isScrollEnabled = fillsScreen
        if !fillsScreen { web.scrollView.contentOffset = .zero }
        #else
        web.autoresizingMask = [.width, .height]
        #endif
    }

    #if os(iOS)
    override func didMoveToWindow() {
        super.didMoveToWindow()
        moved()
    }
    #else
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        moved()
    }
    #endif

    private func moved() {
        if window == nil { DrawingStage.shared.leave(self) } else { DrawingStage.shared.enter(self) }
    }
}
