#if os(macOS)
import AppKit
@testable import HimawariChat
import HimawariCore
import HimawariDesign
@testable import HimawariMacUI
import SwiftUI
import Testing

@MainActor
@Suite(.serialized) struct MacChatUseTests {
    private static let threadId = DemoChatFixtures.osakaThreadId

    private func mac(_ state: DemoChatState) throws -> (MacMainModel, ChatStore) {
        let chat = ChatStore.demo(state)
        return (try MacDemo.signedInMac(chat: chat) { _, _ in .demo(empty: true) }, chat)
    }

    private func answer(in chat: ChatStore) throws -> (message: ThreadMessage, text: String) {
        let message = try #require(chat.messages(in: Self.threadId).last { $0.role == .agent })
        return (message, try #require(chat.texts[message.contentRef]))
    }

    @Test func pressingCopyOnAnAnswerPutsThatAnswerOnThePasteboard() async throws {
        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main).environment(\.chatHoverShown, true))
        defer { screen.window.close() }
        let copy = HimawariChat.L.text("chat.menu.copy")
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("before", forType: .string)
        let written = try await screen.wait {
            let now = NSPasteboard.general.string(forType: .string)
            if let now, now != "before" { return true }
            let buttons = try screen.words().filter { $0.text.hasPrefix(copy) }
            if let last = buttons.min(by: { $0.center.y < $1.center.y }) { try screen.click(last.start) }
            return false
        }
        try #require(written, "pressing \(copy) wrote nothing; on screen:\n\(screen.seen())")
        #expect(NSPasteboard.general.string(forType: .string) == (try answer(in: chat).text))
    }

    @Test func clickingTheStepsOfAnAnswerOpensThemBesideTheChat() async throws {
        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer {
            for sheet in screen.window.sheets { screen.window.endSheet(sheet) }
            screen.window.close()
        }
        let step = try #require(chat.finishedSteps(of: try answer(in: chat).message, in: Self.threadId)?.first)
        let drawn = try await screen.wait { try screen.words().contains { $0.text.contains(step.title) } }
        try #require(drawn, "the steps were not drawn under the answer; on screen:\n\(screen.seen())")
        #expect(!screen.holds("chat.side"))
        #expect(!main.side.isOpen)
        let opened = try await screen.wait {
            if main.side.isOpen || !screen.window.sheets.isEmpty { return true }
            if let shown = try screen.words().first(where: { $0.text.contains(step.title) }) { try screen.click(shown.start) }
            return false
        }
        try #require(opened, "clicking the steps opened nothing; on screen:\n\(screen.seen())")
        #expect(screen.window.sheets.isEmpty)
        let beside = try await screen.wait(seconds: 5) { screen.holds("chat.side") }
        #expect(beside, "the steps are not in the right column; on screen:\n\(screen.seen())")
    }

    @Test func aFileDroppedOnTheChatBecomesAnAttachmentOfTheDraft() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("drop-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("quote.txt")
        try Data("14:00 Shin-Osaka".utf8).write(to: file)

        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.window.close() }
        let draft = chat.drafts.draft(in: Self.threadId)
        #expect(draft.attachments.isEmpty)
        let middle = NSPoint(x: DesignTokens.Mac.windowWidth * 0.6, y: DesignTokens.Mac.windowHeight * 0.5)
        let taken = try await screen.wait { screen.drop([file], at: middle) }
        try #require(taken, "the chat took no file; on screen:\n\(screen.seen())")
        let attached = try await screen.wait(seconds: 10) { !draft.attachments.isEmpty }
        try #require(attached, "the file did not become an attachment; on screen:\n\(screen.seen())")
        #expect(draft.attachments.map(\.name) == ["quote.txt"])
        let shown = try await screen.wait(seconds: 10) { try screen.words().contains { $0.text.contains("quote") } }
        #expect(shown, "the attachment is not in the input box; on screen:\n\(screen.seen())")
    }

    @Test func nothingDroppedLeavesTheDraftEmpty() async throws {
        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.window.close() }
        let drawn = try await screen.wait { try screen.words().count > 3 }
        try #require(drawn)
        #expect(!screen.drop([], at: NSPoint(x: DesignTokens.Mac.windowWidth * 0.6, y: DesignTokens.Mac.windowHeight * 0.5)))
        #expect(chat.drafts.draft(in: Self.threadId).attachments.isEmpty)
    }
}
#endif
