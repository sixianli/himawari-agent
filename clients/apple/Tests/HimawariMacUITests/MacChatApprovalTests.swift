#if os(macOS)
import AppKit
import HimawariChat
import HimawariCore
@testable import HimawariMacUI
@testable import HimawariManage
import HimawariShell
import SwiftUI
import Testing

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
