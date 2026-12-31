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
    let stepLeavesWaiting: Bool
    @State private var chat: ChatStore
    @State private var actions: DeviceActionsModel
    @State private var page: DemoLivePage

    init(stepLeavesWaiting: Bool = false, asksForPassword: Bool = true) {
        self.stepLeavesWaiting = stepLeavesWaiting
        _actions = State(initialValue: .demoHandOver(runId: DemoChatFixtures.handOverRunId, asksForPassword: asksForPassword))
        let page = DemoLivePage()
        let chat = ChatStore.demo(DemoChatFixtures.handOver(stepLeavesWaiting: stepLeavesWaiting))
        chat.demoBrowserLive = { _, size in DemoLiveChannel(page: page, wholeScreen: size.quality == Int(DesignTokens.Chat.liveQuality)) }
        _page = State(initialValue: page)
        _chat = State(initialValue: chat)
    }

    var body: some View {
        MainShell(model: .demo(.active), chat: chat, actions: actions, threadId: DemoChatFixtures.osakaThreadId)
            #if os(iOS)
            .background {
                FingerWatch { [page, chat, stepLeavesWaiting] down in
                    page.fingerChanged(down: down)
                    if down, stepLeavesWaiting { Self.moveTheStepOutOfWaitingAndBack(in: chat) }
                }
            }
            #endif
    }

    private static func moveTheStepOutOfWaitingAndBack(in chat: ChatStore) {
        Task { @MainActor in
            for waiting in [false, true] {
                try? await Task.sleep(for: DemoLivePage.firstPictureAfter)
                DemoChatFixtures.setHandOverStep(waiting: waiting, in: chat)
            }
        }
    }
}

struct DemoPasswordForChat: View {
    @State private var chat: ChatStore
    @State private var actions: DeviceActionsModel

    init(use: String, asked: String, savedFits: Bool? = nil) {
        _chat = State(initialValue: .demo(DemoChatFixtures.passwordFor(asked)))
        _actions = State(initialValue: .demoPasswordFor(use, runId: DemoChatFixtures.handOverRunId, savedFits: savedFits))
    }

    var body: some View {
        MainShell(model: .demo(.active), chat: chat, actions: actions, threadId: DemoChatFixtures.osakaThreadId)
    }
}

struct DemoBrowserStartsChat: View {
    @State private var chat: ChatStore

    init() {
        let page = DemoLivePage()
        let chat = ChatStore.demo(DemoChatFixtures.beforeTheBrowserStarts())
        chat.demoBrowserLive = { _, _ in DemoLiveChannel(page: page) }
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

    func picture(_ number: Int, wholeScreen: Bool) -> BrowserLiveEvent? {
        if wholeScreen { return pictures.first }
        guard let pressedAt = lock.withLock({ pressedAt }), pressedAt.duration(to: .now) >= Self.firstPictureAfter, !pictures.isEmpty else { return nil }
        return pictures[number % pictures.count]
    }

    private static let colors: [Color] = [.hmText, .hmFill]

    private static func picture(color: Color) -> BrowserLiveEvent? {
        #if canImport(UIKit)
        let size = CGSize(width: DesignTokens.Chat.liveCardPicture, height: DesignTokens.Chat.liveCardPicture)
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
    private let wholeScreen: Bool
    private let lock = NSLock()
    private var ready = false
    private var sent = 0

    init(page: DemoLivePage, wholeScreen: Bool = false) {
        self.page = page
        self.wholeScreen = wholeScreen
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
            guard let picture = page.picture(sent, wholeScreen: wholeScreen) else { return nil }
            sent += 1
            return picture
        }
    }
}

#if os(iOS)
private final class FingerRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
    var changed: @MainActor (Bool) -> Void = { _ in }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        changed(true)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        changed(false)
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        changed(false)
        state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
}

private final class FingerHost: UIView {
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

private struct FingerWatch: UIViewRepresentable {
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
