#if os(macOS)
import AppKit
import Foundation
import HimawariCore
@testable import HimawariMacUI
import HimawariShell
import Testing

@MainActor
@Suite struct MacMainTests {
    @Test func withoutASignedInChatThereIsNothingToGoTo() async {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        #expect(!main.isSignedIn)
        #expect(main.destinations.isEmpty)
        main.go(to: .her(.personalization))
        #expect(main.selection == .chat)
        await main.syncWithSignIn()
        #expect(main.workspace == nil)
        #expect(main.settingsSections.isEmpty)
    }

    @Test func talkingFromAPageGoesToTheChat() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        main.selection = .her(.personalization)
        main.talk("把这条记忆改一下")
        #expect(main.selection == .chat)
    }

    @Test func theChatOpensTheWaitingListAndTheDoubtfulMemories() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        main.openApprovals()
        #expect(main.selection == .her(.approvals))
        main.openMemoryBatch(["batch-1", "batch-2"])
        #expect(main.selection == .her(.memory))
        #expect(main.openedMemoryBatch == ["batch-1", "batch-2"])
        main.openApprovals()
        #expect(main.openedMemoryBatch == nil)
    }

    @Test func theChatOpensTheModelPageAndLeavingItForgetsThat() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        main.selection = .her(.personalization)
        #expect(!main.opensModels)
        main.selection = .chat
        main.openModels()
        #expect(main.selection == .her(.personalization))
        #expect(main.opensModels)
        main.selection = .chat
        #expect(!main.opensModels)
    }

    @Test func theChatOpensOneSkillAndLeavingForgetsIt() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        main.openMemoryBatch(["batch-1"])
        main.openSkill("expense-report")
        #expect(main.selection == .her(.personalization))
        #expect(main.openedSkill == "expense-report")
        #expect(main.openedMemoryBatch == nil)
        main.openMemoryBatch(["batch-1"])
        #expect(main.openedSkill == nil)
        main.openSkill("expense-report")
        main.openModels()
        #expect(main.openedSkill == nil)
        main.openSkill("expense-report")
        #expect(!main.opensModels)
        main.selection = .chat
        #expect(main.openedSkill == nil)
    }

    @Test func theChatOpensTheOwedThingItRecordedAndForgetsItOnTheWayOut() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        main.openOwed(["owed-1"])
        #expect(main.selection == .her(.owed))
        #expect(main.openedOwed == ["owed-1"])
        #expect(main.sidebarSelection == nil)
        main.selection = .chat
        #expect(main.openedOwed == nil)
    }

    @Test func aPageThatIsNotInTheSidebarStaysOpenWhenTheSidebarHasNothingSelected() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        main.selection = .her(.about)
        #expect(main.sidebarSelection == nil)
        main.sidebarSelection = nil
        #expect(main.selection == .her(.about))
        main.sidebarSelection = .chat
        #expect(main.selection == .chat)
    }

    @Test func whatHimawariDidHasItsOwnPlaceInTheSidebar() {
        #expect(MacDestination.sidebarSections.contains(.doneActions))
    }

    @Test func onlyApprovalsCarryABadge() {
        let main = MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
        #expect(main.badge(for: .chat) == 0)
        #expect(main.badge(for: .her(.personalization)) == 0)
        #expect(main.badge(for: .her(.approvals)) == 0)
    }

    @Test func theMenuShowsTheGlobalShortcutOnTalk() {
        let item = NSMenuItem()
        MenuBarController.apply(.optionSpace, to: item)
        #expect(item.keyEquivalent == " ")
        #expect(item.keyEquivalentModifierMask == [.option])

        let letter = NSMenuItem()
        MenuBarController.apply(KeyShortcut(keyCode: 4, modifiers: KeyShortcut.commandModifier | KeyShortcut.shiftModifier, key: "H"), to: letter)
        #expect(letter.keyEquivalent == "h")
        #expect(letter.keyEquivalentModifierMask == [.command, .shift])
    }

    @Test func updatesTurnOnOnlyWithAnHTTPSFeedAndAFullPublicKey() {
        let key = Data(repeating: 7, count: 32).base64EncodedString()
        #expect(MacUpdater.isConfigured(feed: "https://github.com/o/r/releases/download/mac-updates/appcast.xml", publicKey: key))
        #expect(!MacUpdater.isConfigured(feed: "", publicKey: ""))
        #expect(!MacUpdater.isConfigured(feed: nil, publicKey: key))
        #expect(!MacUpdater.isConfigured(feed: "http://example.com/appcast.xml", publicKey: key))
        #expect(!MacUpdater.isConfigured(feed: "https://example.com/appcast.xml", publicKey: Data(repeating: 7, count: 16).base64EncodedString()))
        #expect(!MacUpdater.isConfigured(feed: "https://example.com/appcast.xml", publicKey: "$(HIMAWARI_UPDATE_KEY)"))
    }
}
#endif
