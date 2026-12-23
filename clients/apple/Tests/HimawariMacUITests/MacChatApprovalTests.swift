#if os(macOS)
import AppKit
import HimawariChat
import HimawariCore
import HimawariDesign
@testable import HimawariMacUI
@testable import HimawariManage
import HimawariShell
import SwiftUI
import Testing
import Vision

private final class FrontWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var isKeyWindow: Bool { true }
}

@MainActor
private struct MacScreen {
    struct Words {
        let text: String
        let center: NSPoint
        let start: NSPoint
    }

    let window: NSWindow
    let host: NSView

    init(_ view: some View) {
        _ = NSApplication.shared
        let host = NSHostingView(rootView: view)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        let window = FrontWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        window.makeKey()
        host.layoutSubtreeIfNeeded()
        self.window = window
        self.host = host
    }

    func button(_ label: String) throws -> NSPoint? {
        if let named = button(label, under: host, depth: 0) { return named }
        return try words().first { $0.text == label }?.center
    }

    private func button(_ label: String, under element: Any, depth: Int) -> NSPoint? {
        guard depth < 100, let node = element as? any NSAccessibilityProtocol else { return nil }
        let frame = node.accessibilityFrame()
        let named = node.accessibilityLabel() == label || node.accessibilityTitle() == label
        if named, node.accessibilityRole() == .button, node.isAccessibilityEnabled(), !frame.isEmpty {
            return window.convertPoint(fromScreen: NSPoint(x: frame.midX, y: frame.midY))
        }
        for child in node.accessibilityChildren() ?? [] {
            if let found = button(label, under: child, depth: depth + 1) { return found }
        }
        return nil
    }

    private func names(under element: Any, depth: Int) -> [String] {
        guard depth < 100, let node = element as? any NSAccessibilityProtocol else { return [] }
        let own = [node.accessibilityRole()?.rawValue, node.accessibilityLabel(), node.accessibilityTitle()].compactMap { $0 }.filter { !$0.isEmpty }
        return [own.joined(separator: " ")] + (node.accessibilityChildren() ?? []).flatMap { names(under: $0, depth: depth + 1) }
    }

    func words() throws -> [Words] {
        host.layoutSubtreeIfNeeded()
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(host.bounds.width) * 2,
            pixelsHigh: Int(host.bounds.height) * 2,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        bitmap.size = host.bounds.size
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let picture = try #require(bitmap.cgImage)
        let reading = VNRecognizeTextRequest()
        reading.recognitionLevel = .accurate
        reading.recognitionLanguages = ["en-US", "zh-Hans"]
        reading.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: picture).perform([reading])
        return (reading.results ?? []).compactMap { found in
            guard let text = found.topCandidates(1).first?.string else { return nil }
            let box = found.boundingBox
            let y = box.midY * host.bounds.height
            return Words(text: text, center: NSPoint(x: box.midX * host.bounds.width, y: y), start: NSPoint(x: box.minX * host.bounds.width + box.height * host.bounds.height, y: y))
        }
    }

    func click(_ point: NSPoint) throws {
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
        if let waiting = NSApplication.shared.nextEvent(matching: .leftMouseUp, until: Date(), inMode: .default, dequeue: true) {
            window.sendEvent(waiting)
        }
    }

    func wait(seconds: Double = 30, _ reached: () throws -> Bool) async throws -> Bool {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while ContinuousClock.now < deadline {
            if try reached() { return true }
            try await Task.sleep(for: .milliseconds(200))
        }
        return false
    }

    func seen() -> String {
        let read = ((try? words()) ?? []).map { "\($0.text) (\(Int($0.center.x)), \(Int($0.center.y)))" }
        return (["read from the picture:"] + read + ["named for accessibility:"] + names(under: host, depth: 0)).joined(separator: "\n")
    }
}

@MainActor
@Suite(.serialized) struct MacChatApprovalTests {
    private static let site = "jal.co.jp"
    private static let runId = DemoChatFixtures.opensSiteRunId

    private func mac(waiting: Bool) throws -> (MacMainModel, DeviceActionsModel) {
        let main = try MacDemo.signedInMac(chat: .demo(DemoChatFixtures.opensSite(waiting: waiting))) { app, store in
            let actions = DeviceActionsModel(
                api: app.api,
                executor: DeviceActionExecutor(transport: app.api, journal: DeviceActionJournal(store: store), handlers: []),
                confirm: app.confirmKey,
                store: store
            )
            actions.pending = waiting ? DeviceActionsDemo.opensSite(runId: Self.runId) : []
            return actions
        }
        return (main, try #require(main.app.actions))
    }

    private func confirm() throws -> String {
        ApprovalWords.confirm(try #require(DeviceActionsDemo.opensSite(runId: Self.runId).first))
    }

    @Test func aStepWaitingForTheOwnerCanBeApprovedRightInTheMacChat() async throws {
        let (main, actions) = try mac(waiting: true)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.window.close() }
        let label = try confirm()
        let shown = try await screen.wait { try screen.button(label) != nil }
        try #require(shown, "no \(label) button in the Mac chat; on screen:\n\(screen.seen())")

        #expect(actions.problem == nil)
        let answered = try await screen.wait {
            if actions.problem != nil { return true }
            if let button = try screen.button(label) { try screen.click(button) }
            return false
        }
        #expect(answered, "clicking \(label) did nothing; on screen:\n\(screen.seen())")
        #expect(main.selection == .chat)
    }

    @Test func aMacChatWithNothingWaitingShowsNoApproveButton() async throws {
        let (main, _) = try mac(waiting: false)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.window.close() }
        let label = try confirm()
        let drawn = try await screen.wait { try screen.words().contains { $0.text.contains(Self.site) } }
        try #require(drawn, "the chat was not drawn; on screen:\n\(screen.seen())")
        let shown = try await screen.wait(seconds: 2) { try screen.button(label) != nil }
        #expect(!shown, "an approve button with nothing to approve; on screen:\n\(screen.seen())")
    }

    @Test func clickingTheStepBeingDoneOpensItsStepsAtAReadableSize() async throws {
        let (main, _) = try mac(waiting: false)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer {
            for sheet in screen.window.sheets { screen.window.endSheet(sheet) }
            screen.window.close()
        }
        let opened = try await screen.wait {
            if !screen.window.sheets.isEmpty { return true }
            if let step = try screen.words().first(where: { $0.text.contains(Self.site) }) { try screen.click(step.start) }
            return false
        }
        try #require(opened, "clicking the step opened nothing; on screen:\n\(screen.seen())")
        let sheet = try #require(screen.window.sheets.first)
        #expect(sheet.frame.width >= DesignTokens.Mac.settingsWidth)
        #expect(sheet.frame.height >= DesignTokens.Mac.settingsHeight)
    }

    @Test func aCopyOnTheMacReachesTheSystemPasteboard() {
        SystemCopy.write("before")
        SystemCopy.write("let answer = 42")
        #expect(NSPasteboard.general.string(forType: .string) == "let answer = 42")
    }

    @Test func aChatPutTogetherByHandLeavesTheOwnerWithoutTheButton() async throws {
        let screen = MacScreen(
            ChatView(store: .demo(DemoChatFixtures.opensSite()), threadId: DemoChatFixtures.osakaThreadId)
                .frame(width: 760, height: 520)
        )
        defer { screen.window.close() }
        let label = try confirm()
        let drawn = try await screen.wait { try screen.words().contains { $0.text.contains(Self.site) } }
        try #require(drawn, "the chat was not drawn; on screen:\n\(screen.seen())")
        let shown = try await screen.wait(seconds: 2) { try screen.button(label) != nil }
        #expect(!shown)
    }
}
#endif
