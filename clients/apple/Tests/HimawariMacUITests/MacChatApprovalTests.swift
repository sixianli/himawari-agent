#if os(macOS)
import AppKit
@testable import HimawariChat
import HimawariCore
import HimawariDesign
@testable import HimawariMacUI
@testable import HimawariManage
import HimawariShell
import SwiftUI
import Testing

private final class AnswerRecordingServer: HTTPExchange, @unchecked Sendable {
    private struct Envelope: Decodable {
        struct Payload: Decodable {
            let approvalRequestId: String?
            let decision: String?
        }

        let type: String
        let payload: Payload
    }

    private let lock = NSLock()
    private var bodies: [Data] = []

    var answers: [String] {
        lock.withLock { bodies }
            .compactMap { try? JSONDecoder().decode(Envelope.self, from: $0) }
            .filter { $0.type == "approval.respond" }
            .map { "\($0.payload.approvalRequestId ?? "-") \($0.payload.decision ?? "-")" }
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        lock.withLock { bodies.append(request.httpBody ?? Data()) }
        if request.url?.path.hasSuffix("/approvals/challenge") == true {
            return HTTPExchangeResponse(status: 201, body: Data(#"{"challenge":"\#(String(repeating: "A", count: 48))"}"#.utf8))
        }
        return HTTPExchangeResponse(status: 500, body: Data("{}".utf8))
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }
}

@MainActor
private struct MacScreen {
    static let composerTop: CGFloat = 100
    static let clickEvery: CGFloat = 9

    let window: NSWindow
    let host: NSView

    init(_ view: some View) {
        AppKitException.tellBeforeCrashing()
        _ = NSApplication.shared.setActivationPolicy(.accessory)
        let host = NSHostingView(rootView: view)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        let window = MacDemoWindow(contentRect: host.frame, styleMask: [.titled])
        window.contentView = host
        window.orderFrontRegardless()
        window.makeKey()
        host.layoutSubtreeIfNeeded()
        self.window = window
        self.host = host
    }

    func close() {
        closeSheets()
        window.close()
    }

    func closeSheets() {
        for sheet in window.sheets { window.endSheet(sheet) }
    }

    private func click(_ point: NSPoint) throws {
        func mouse(_ type: NSEvent.EventType) throws -> NSEvent {
            try #require(NSEvent.mouseEvent(
                with: type,
                location: point,
                modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber,
                context: nil,
                eventNumber: 0,
                clickCount: 1,
                pressure: type == .leftMouseDown ? 1 : 0
            ))
        }
        let press = try mouse(.leftMouseDown)
        let release = try mouse(.leftMouseUp)
        NSApplication.shared.postEvent(release, atStart: false)
        window.sendEvent(press)
        _ = NSApplication.shared.nextEvent(matching: .leftMouseUp, until: Date(), inMode: .default, dequeue: true)
        window.sendEvent(release)
    }

    func dangerPixels() -> Int {
        guard let picture = cached(), let danger = NSColor(Color.hmDanger).usingColorSpace(.sRGB) else { return 0 }
        var found = 0
        for x in stride(from: 0, to: picture.pixelsWide, by: 2) {
            for y in stride(from: 0, to: picture.pixelsHigh, by: 2) {
                guard let color = picture.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                let away = abs(color.redComponent - danger.redComponent) + abs(color.greenComponent - danger.greenComponent) + abs(color.blueComponent - danger.blueComponent)
                if away < 0.15 { found += 1 }
            }
        }
        return found
    }

    func clickUpwards(at columns: [CGFloat], keepingSheets: Bool, until reached: () -> Bool) async throws -> Bool {
        for column in columns {
            for y in stride(from: Self.composerTop, to: host.bounds.height, by: Self.clickEvery) {
                if reached() { return true }
                if !keepingSheets { closeSheets() }
                try click(NSPoint(x: column, y: y))
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        return reached()
    }

    func keepClicking(at columns: [CGFloat], keepingSheets: Bool, seconds: Double = 40, until reached: () -> Bool) async throws -> Bool {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while ContinuousClock.now < deadline {
            if try await clickUpwards(at: columns, keepingSheets: keepingSheets, until: reached) { return true }
            try await Task.sleep(for: .milliseconds(200))
        }
        return false
    }

    func describe() {
        print("UNIT_TEST_DETAIL window size=\(host.bounds.size) visible=\(window.isVisible) key=\(window.isKeyWindow) seen=\(window.occlusionState.contains(.visible)) sheets=\(window.sheets.count)")
        describe(host, depth: 0)
        for y in stride(from: Self.composerTop, to: host.bounds.height, by: 60) {
            let hit = host.hitTest(NSPoint(x: host.bounds.width * 0.8, y: y)).map { String(describing: type(of: $0)) } ?? "nothing"
            print("UNIT_TEST_DETAIL hit y=\(Int(y)) \(hit)")
        }
        for name in names(under: host, depth: 0).prefix(60) { print("UNIT_TEST_DETAIL named \(name)") }
        print("UNIT_TEST_DETAIL picture screen \(small(photographed()))")
        print("UNIT_TEST_DETAIL picture cached \(small(cached()))")
    }

    private func photographed() -> NSBitmapImageRep? {
        let picture = FileManager.default.temporaryDirectory.appendingPathComponent("mac-screen-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: picture) }
        let camera = Process()
        camera.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        camera.arguments = ["-x", "-o", "-l\(window.windowNumber)", picture.path]
        do { try camera.run() } catch { return nil }
        camera.waitUntilExit()
        return (try? Data(contentsOf: picture)).flatMap { NSBitmapImageRep(data: $0) }
    }

    private func cached() -> NSBitmapImageRep? {
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return nil }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return bitmap
    }

    private func small(_ bitmap: NSBitmapImageRep?) -> String {
        bitmap?.representation(using: .jpeg, properties: [.compressionFactor: 0.3])?.base64EncodedString() ?? "none"
    }

    private func describe(_ view: NSView, depth: Int) {
        guard depth < 12 else { return }
        let frame = view.frame
        print("UNIT_TEST_DETAIL view \(String(repeating: "  ", count: depth))\(String(describing: type(of: view)).prefix(60)) \(Int(frame.minX)),\(Int(frame.minY)) \(Int(frame.width))x\(Int(frame.height))\(view.isHidden ? " hidden" : "")")
        for child in view.subviews { describe(child, depth: depth + 1) }
    }

    private func names(under element: Any, depth: Int) -> [String] {
        guard depth < 60, let node = element as? any NSAccessibilityProtocol else { return [] }
        let own = [node.accessibilityRole()?.rawValue, node.accessibilityLabel(), node.accessibilityTitle()].compactMap { $0 }.filter { !$0.isEmpty }
        return [own.joined(separator: " ")] + (node.accessibilityChildren() ?? []).flatMap { names(under: $0, depth: depth + 1) }
    }
}

@MainActor
@Suite(.serialized) struct MacChatApprovalTests {
    private static let runId = DemoChatFixtures.opensSiteRunId
    private static let confirmColumns = [0.8, 0.7].map { $0 * (DesignTokens.Mac.windowMinWidth + DesignTokens.Mac.sidebarWidth) }
    private static let stepColumns = [50, 90, 130].map { $0 + DesignTokens.Mac.sidebarWidth }

    private func mac(waiting: Bool) throws -> (MacMainModel, AnswerRecordingServer) {
        let server = AnswerRecordingServer()
        let http = DeviceHTTPClient(exchange: server)
        let key = try SoftwareKeySigner()
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: key))
        let api = DeviceAPI(http: http)
        let main = try MacDemo.signedInMac(chat: .demo(DemoChatFixtures.opensSite(waiting: waiting))) { _, store in
            let actions = DeviceActionsModel(
                api: api,
                executor: DeviceActionExecutor(transport: api, journal: DeviceActionJournal(store: store), handlers: []),
                confirm: key,
                store: store
            )
            actions.pending = waiting ? DeviceActionsDemo.opensSite(runId: Self.runId) : []
            return actions
        }
        return (main, server)
    }

    @Test func aStepWaitingForTheOwnerCanBeApprovedRightInTheMacChat() async throws {
        let (main, server) = try mac(waiting: true)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let answered = try await screen.keepClicking(at: Self.confirmColumns, keepingSheets: false) { !server.answers.isEmpty }
        if !answered { screen.describe() }
        #expect(answered, "nowhere in the Mac chat can the waiting step be approved")
        #expect(server.answers.first == "apr_demo_opens_site approved")
        #expect(main.selection == .chat)
    }

    private func anAnswerThatDidNotGetThrough(without parts: Set<TranscriptProbe.Part>) async throws {
        TranscriptProbe.start(without: parts)
        defer { TranscriptProbe.start(without: []) }
        AppKitException.tell("without \(parts)")
        let (main, server) = try mac(waiting: true)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        AppKitException.tell("the card has been on screen for 2 seconds, scrollers=\(NSScroller.preferredScrollerStyle.rawValue)")
        for reading in TranscriptProbe.readings.suffix(6) { AppKitException.tell("before \(reading)") }
        let before = screen.dangerPixels()
        let actions = try #require(main.app.actions)
        let waiting = try #require(actions.pending.first)
        let answered = await actions.respond(waiting, approved: true)
        AppKitException.tell("the answer did not get through, the card now has to say so")
        try await Task.sleep(for: .seconds(2))
        for reading in TranscriptProbe.readings.suffix(12) { AppKitException.tell("after \(reading)") }
        #expect(!answered)
        #expect(server.answers == ["apr_demo_opens_site approved"])
        #expect(actions.notices[waiting.id]?.text == DeviceActionsText.notSent)
        #expect(screen.dangerPixels() > before, "the Mac chat does not say the answer never got through")
        #expect(screen.window.isVisible)
    }

    @Test func anAnswerThatDidNotGetThroughSaysSoInTheMacChatAndTheWindowStays() async throws {
        try await anAnswerThatDidNotGetThrough(without: [])
    }

    @Test func probeWithoutTheLazyStack() async throws { try await anAnswerThatDidNotGetThrough(without: [.lazyStack]) }
    @Test func probeWithoutFollowing() async throws { try await anAnswerThatDidNotGetThrough(without: [.follow]) }
    @Test func probeWithoutTheSizeAnchor() async throws { try await anAnswerThatDidNotGetThrough(without: [.sizeAnchor]) }
    @Test func probeWithoutTheLegacyScroller() async throws { try await anAnswerThatDidNotGetThrough(without: [.legacyScroller]) }
    @Test func probeWithoutTheEdgeEffect() async throws { try await anAnswerThatDidNotGetThrough(without: [.edgeEffect]) }
    @Test func probeWithoutAnyOfThem() async throws { try await anAnswerThatDidNotGetThrough(without: Set(TranscriptProbe.Part.allCases)) }

    @Test func aMacChatWithNothingWaitingHasNothingToApprove() async throws {
        let (main, server) = try mac(waiting: false)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        _ = try await screen.clickUpwards(at: Self.confirmColumns, keepingSheets: false) { false }
        #expect(server.answers.isEmpty)
        #expect(main.selection == .chat)
    }

    @Test func aChatPutTogetherByHandLeavesTheOwnerWithNothingToApprove() async throws {
        let (_, server) = try mac(waiting: true)
        let width = DesignTokens.Mac.windowMinWidth
        let screen = MacScreen(
            ChatView(store: .demo(DemoChatFixtures.opensSite(waiting: true)), threadId: DemoChatFixtures.osakaThreadId)
                .frame(width: width, height: DesignTokens.Mac.windowMinHeight)
        )
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        _ = try await screen.clickUpwards(at: Self.confirmColumns.map { $0 - DesignTokens.Mac.sidebarWidth }, keepingSheets: false) { false }
        #expect(server.answers.isEmpty)
    }

    @Test func clickingTheStepBeingDoneOpensItsStepsAtAReadableSize() async throws {
        let (main, _) = try mac(waiting: false)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let opened = try await screen.keepClicking(at: Self.stepColumns, keepingSheets: true) { !screen.window.sheets.isEmpty }
        if !opened { screen.describe() }
        try #require(opened, "clicking the step in progress opens nothing")
        let sheet = try #require(screen.window.sheets.first)
        #expect(sheet.frame.width >= DesignTokens.Mac.settingsWidth)
        #expect(sheet.frame.height >= DesignTokens.Mac.settingsHeight)
    }

    @Test func aCopyOnTheMacReachesTheSystemPasteboard() {
        SystemCopy.write("before")
        SystemCopy.write("let answer = 42")
        #expect(NSPasteboard.general.string(forType: .string) == "let answer = 42")
    }
}
#endif
