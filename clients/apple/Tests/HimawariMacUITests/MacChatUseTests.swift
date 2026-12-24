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
    private static let middle = NSPoint(x: DesignTokens.Mac.windowWidth * 0.6, y: DesignTokens.Mac.windowHeight * 0.5)
    private static let copyColumns = MacScreen.chatColumns([0.034]) + MacScreen.chatColumns(
        [0.05],
        from: DesignTokens.Mac.sidebarWidth,
        width: DesignTokens.Mac.windowWidth - DesignTokens.Mac.sidebarWidth - DesignTokens.Mac.inspectorWidth
    )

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
        defer { screen.close() }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("before", forType: .string)
        let written = try await screen.keepClicking(at: Self.copyColumns, keepingSheets: false) {
            NSPasteboard.general.string(forType: .string) != "before"
        }
        if !written { screen.describe() }
        try #require(written, "pressing copy under the answer wrote nothing")
        #expect(NSPasteboard.general.string(forType: .string) == (try answer(in: chat).text))
    }

    @Test func aCopyOnTheMacReachesTheSystemPasteboard() {
        SystemCopy.write("before")
        SystemCopy.write("let answer = 42")
        #expect(NSPasteboard.general.string(forType: .string) == "let answer = 42")
    }

    @Test func clickingTheStepsOfAnAnswerOpensThemBesideTheChat() async throws {
        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let runId = try #require(try answer(in: chat).message.runId)
        try await Task.sleep(for: .seconds(2))
        _ = try await screen.clickUpwards(at: MacScreen.chatColumns([0.97]), keepingSheets: true) { main.side.isOpen }
        #expect(!main.side.isOpen, "clicking next to the answer opened a page")
        let opened = try await screen.keepClicking(at: MacScreen.chatColumns([0.04, 0.09]), keepingSheets: true) {
            main.side.isOpen || !screen.window.sheets.isEmpty
        }
        if !opened { screen.describe() }
        try #require(opened, "clicking the steps opened nothing")
        #expect(screen.window.sheets.isEmpty, "the steps cover the chat")
        #expect(main.side.page?.id == "steps:\(runId)")
        #expect(main.side.isShown)
        #expect(main.selection == .chat)
    }

    @Test func aFileDroppedOnTheChatBecomesAnAttachmentOfTheDraft() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("drop-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("quote.txt")
        try Data("14:00 Shin-Osaka".utf8).write(to: file)

        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let draft = chat.drafts.draft(in: Self.threadId)
        #expect(draft.attachments.isEmpty)
        let taken = try await screen.wait { screen.drop([file], at: Self.middle) }
        if !taken { screen.describe() }
        try #require(taken, "the chat took no file")
        let attached = try await screen.wait(seconds: 10) { !draft.attachments.isEmpty }
        try #require(attached, "the dropped file did not become an attachment")
        #expect(draft.attachments.map(\.name) == ["quote.txt"])
    }

    @Test func nothingDroppedLeavesTheDraftEmpty() async throws {
        let (main, chat) = try mac(DemoChatFixtures.answered())
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        try await Task.sleep(for: .seconds(2))
        #expect(!screen.drop([], at: Self.middle))
        #expect(chat.drafts.draft(in: Self.threadId).attachments.isEmpty)
    }
}
#endif
