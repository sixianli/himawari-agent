#if DEBUG
import Foundation
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

struct DemoHandOverChat: View {
    @State private var chat: ChatStore
    @State private var actions = DeviceActionsModel.demoHandOver(runId: DemoChatFixtures.handOverRunId)
    @State private var page: DemoLivePage

    init() {
        let page = DemoLivePage()
        let chat = ChatStore.demo(DemoDuringPress.launched == .stepLeavesWaiting ? DemoChatFixtures.handOver(runStatus: "running") : DemoChatFixtures.handOver())
        chat.demoBrowserLive = { _, _, _ in DemoLiveChannel(page: page) }
        _page = State(initialValue: page)
        _chat = State(initialValue: chat)
    }

    var body: some View {
        MainShell(model: .demo(.active), chat: chat, actions: actions, threadId: DemoChatFixtures.osakaThreadId)
            #if os(iOS)
            .background {
                FingerWatch { [page, chat, actions] down in
                    page.fingerChanged(down: down)
                    if down { DemoDuringPress.launched?.start(chat: chat, actions: actions) }
                }
            }
            #endif
    }
}

@MainActor
enum DemoDuringPress: String {
    case nothing
    case stall
    case stepRewritten
    case approvalsReloaded
    case stepLeavesWaiting
    case stallThenEverything

    static let launchKey = "HimawariDemoDuringPress"
    static let stallLasts: TimeInterval = 0.6
    static let afterTheHighlight: Duration = .milliseconds(40)
    static let changes = 8

    static var launched: DemoDuringPress? {
        UserDefaults.standard.string(forKey: launchKey).flatMap(DemoDuringPress.init(rawValue:))
    }

    func start(chat: ChatStore, actions: DeviceActionsModel) {
        Task { @MainActor in
            try? await Task.sleep(for: Self.afterTheHighlight)
            switch self {
            case .nothing:
                break
            case .stall:
                Self.blockMainThread()
            case .stallThenEverything:
                Self.blockMainThread()
                DemoChatFixtures.rewriteTheWaitingStep(in: chat, change: 1)
                actions.demoReloadPending()
            case .stepRewritten, .approvalsReloaded, .stepLeavesWaiting:
                for change in 1...Self.changes {
                    try? await Task.sleep(for: DemoLiveChannel.interval)
                    apply(change, chat: chat, actions: actions)
                }
            }
        }
    }

    private func apply(_ change: Int, chat: ChatStore, actions: DeviceActionsModel) {
        switch self {
        case .stepRewritten: DemoChatFixtures.rewriteTheWaitingStep(in: chat, change: change)
        case .stepLeavesWaiting: DemoChatFixtures.rewriteTheWaitingStep(in: chat, change: change, waiting: change.isMultiple(of: 2))
        case .approvalsReloaded: actions.demoReloadPending()
        case .nothing, .stall, .stallThenEverything: break
        }
    }

    private static func blockMainThread() {
        usleep(useconds_t(stallLasts * 1_000_000))
    }
}

struct DemoBrowserStartsChat: View {
    @State private var chat: ChatStore

    init() {
        let page = DemoLivePage()
        let chat = ChatStore.demo(DemoChatFixtures.beforeTheBrowserStarts())
        chat.demoBrowserLive = { _, _, _ in DemoLiveChannel(page: page) }
        _chat = State(initialValue: chat)
    }

    var body: some View {
        ChatView(store: chat, threadId: DemoChatFixtures.osakaThreadId)
            #if os(iOS)
            .background {
                FingerWatch { [chat] down in
                    guard down else { return }
                    Task {
                        try? await Task.sleep(for: DemoLivePage.firstPictureAfter)
                        DemoChatFixtures.startTheBrowser(in: chat)
                    }
                }
            }
            #endif
    }
}

final class DemoLivePage: @unchecked Sendable {
    static let firstPictureAfter: Duration = .milliseconds(200)

    private let lock = NSLock()
    private var pressedAt: ContinuousClock.Instant?
    private let pictures: [BrowserLiveEvent]

    init() {
        pictures = Self.colors.compactMap(Self.picture(color:))
    }

    func fingerChanged(down: Bool) {
        lock.withLock { pressedAt = down ? .now : nil }
    }

    func picture(_ number: Int) -> BrowserLiveEvent? {
        guard let pressedAt = lock.withLock({ pressedAt }), pressedAt.duration(to: .now) >= Self.firstPictureAfter, !pictures.isEmpty else { return nil }
        return pictures[number % pictures.count]
    }

    private static let colors: [Color] = [.hmText, .hmFill]

    private static func picture(color: Color) -> BrowserLiveEvent? {
        #if canImport(UIKit)
        let size = CGSize(width: DesignTokens.Chat.liveThumbWidth, height: DesignTokens.Chat.liveThumbHeight)
        let image = UIGraphicsImageRenderer(size: size).jpegData(withCompressionQuality: 0.4) { context in
            UIColor(color).setFill()
            context.fill(CGRect(origin: .zero, size: size))
        }
        return BrowserLiveEvent.decode(Data(#"{"type":"frame","data":"\#(image.base64EncodedString())","width":\#(Int(size.width)),"height":\#(Int(size.height)),"url":"https://sign-in.example.com/"}"#.utf8))
        #else
        return nil
        #endif
    }
}

final class DemoLiveChannel: BrowserLiveChannel, @unchecked Sendable {
    static let interval: Duration = .milliseconds(50)

    private let page: DemoLivePage
    private let lock = NSLock()
    private var ready = false
    private var sent = 0

    init(page: DemoLivePage) {
        self.page = page
    }

    func send(_ command: BrowserLiveCommand) async throws {}

    func receive() async throws -> BrowserLiveEvent? {
        if firstTime() { return .ready(mode: .view, url: "https://sign-in.example.com/") }
        while true {
            try await Task.sleep(for: Self.interval)
            if let picture = nextPicture() { return picture }
        }
    }

    func close() {}

    private func firstTime() -> Bool {
        lock.withLock {
            defer { ready = true }
            return !ready
        }
    }

    private func nextPicture() -> BrowserLiveEvent? {
        lock.withLock {
            guard let picture = page.picture(sent) else { return nil }
            sent += 1
            return picture
        }
    }
}

#if os(iOS)
final class FingerRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
    var changed: @MainActor (Bool) -> Void = { _ in }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        changed(true)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        changed(false)
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        PressTrace.note("finger cancelled")
        changed(false)
        state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
}

final class FingerHost: UIView {
    let recognizer = FingerRecognizer(target: nil, action: nil)

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard let window, recognizer.view !== window else { return }
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesBegan = false
        recognizer.delaysTouchesEnded = false
        recognizer.delegate = recognizer
        window.addGestureRecognizer(recognizer)
    }
}

struct FingerWatch: UIViewRepresentable {
    let changed: @MainActor (Bool) -> Void

    func makeUIView(context: Context) -> FingerHost {
        FingerHost()
    }

    func updateUIView(_ view: FingerHost, context: Context) {
        view.recognizer.changed = changed
    }
}
#endif
#endif
