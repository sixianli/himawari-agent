#if os(macOS)
import AppKit
import Foundation
import HimawariChat
import HimawariCore
import HimawariDesign
@testable import HimawariManage
@testable import HimawariMacUI
import HimawariShell
import Testing

@MainActor
@Suite struct MacMainTests {
    private func signedOut() -> MacMainModel {
        MacMainModel(app: AppModel.demo(.active, host: "himawari.example.com", kind: .mac))
    }

    private func signedIn(_ state: DemoChatState = DemoChatFixtures.answered(), approvals: Bool = false) throws -> MacMainModel {
        let main = try MacDemo.signedInMac(chat: .demo(state)) { _, _ in .demo(empty: !approvals) }
        main.useDemo(.macDemo())
        return main
    }

    @Test func withoutASignedInChatThereIsNothingToGoTo() async {
        let main = signedOut()
        #expect(!main.isSignedIn)
        #expect(main.destinations.isEmpty)
        main.go(to: .her(.memory))
        #expect(main.selection == .chat)
        await main.syncWithSignIn()
        #expect(main.workspace == nil)
        #expect(main.herGroups.isEmpty)
    }

    @Test func theSidebarHoldsWhatHimawariHasInOneOrder() throws {
        let main = try signedIn()
        #expect(main.destinations.first == .chat)
        #expect(main.destinations.contains(.her(.memory)))
        #expect(main.destinations.contains(.her(.files)))
        #expect(main.destinations.contains(.her(.tasks)))
        #expect(main.destinations.contains(.her(.doneActions)))
        #expect(main.destinations.contains(.her(.timers)))
        #expect(Set(main.destinations).count == main.destinations.count)
    }

    @Test func approvalsAreInTheSidebarOnlyWhileSomethingWaits() throws {
        let nothing = try signedIn()
        #expect(!nothing.destinations.contains(.her(.approvals)))
        #expect(nothing.badge(for: .her(.approvals)) == nil)
        nothing.selection = .her(.approvals)
        nothing.leaveWhatIsGone()
        #expect(nothing.selection == .chat)

        let waiting = try signedIn(approvals: true)
        #expect(waiting.destinations.prefix(2) == [.chat, .her(.approvals)])
        let count = try #require(waiting.app.actions?.waitingCount)
        #expect(waiting.badge(for: .her(.approvals)) == .count(count))
        #expect(waiting.badge(for: .chat) == nil)
        #expect(waiting.badge(for: .her(.memory)) == nil)
        waiting.selection = .her(.approvals)
        waiting.leaveWhatIsGone()
        #expect(waiting.selection == .her(.approvals))
    }

    @Test func everySettingsPageHasItsOwnTab() {
        let ids = MacSettingsTab.all.map(\.id)
        #expect(Set(ids).count == ids.count)
        for tab in HerSettingsTab.allCases { #expect(MacSettingsTab.all.contains(.her(tab))) }
    }

    @Test func talkingFromAPagePutsTheWordsInTheMainThreadAndGoesToTheChat() throws {
        let main = try signedIn()
        main.selection = .her(.memory)
        main.talk("把这条记忆改一下")
        #expect(main.selection == .chat)
        let chat = try #require(main.app.chat)
        #expect(chat.drafts.draft(in: DemoChatFixtures.osakaThreadId).text == "把这条记忆改一下")
    }

    @Test func theChatOpensTheWaitingListTheDoubtfulMemoriesAndTheSoul() {
        let main = signedOut()
        main.openApprovals()
        #expect(main.selection == .her(.approvals))
        main.openMemoryBatch(["batch-1", "batch-2"])
        #expect(main.selection == .her(.memory))
        #expect(main.opening?.target == .memoryBatch(["batch-1", "batch-2"]))
        main.openSoul()
        #expect(main.selection == .her(.soul))
        #expect(main.opening == nil)
    }

    @Test func theChatOpensTheModelPageInSettingsAndNothingElse() {
        let main = signedOut()
        var shown: [MacSettingsTab] = []
        main.showSettings = { shown.append($0) }
        main.openModels()
        #expect(shown == [.her(.personalization)])
        #expect(main.opening?.target == .models)
        #expect(main.selection == .chat)
    }

    @Test func theSidebarFollowsTheThreeQuestionsAndKeepsTheOperatingPageLast() {
        #expect(HerSection.allCases == [.approvals, .timers, .tasks, .doneActions, .owed, .soul, .memory, .skills, .files, .projects, .mailbox, .phone, .developer])
        let entries = HerSection.allCases.compactMap(\.entry)
        let afterTheJobs = Array(entries.drop { $0.group == .matters })
        #expect(afterTheJobs == HerEntry.allCases.filter { $0.group != .matters && entries.contains($0) })
    }

    @Test func theChatOpensOneSkillAndLeavingForgetsIt() throws {
        let main = try signedIn()
        main.openMemoryBatch(["batch-1"])
        main.openSkill("expense-report")
        #expect(main.selection == .her(.skills))
        #expect(main.opening?.target == .skill("expense-report"))
        main.openMemoryBatch(["batch-1"])
        #expect(main.opening?.target == .memoryBatch(["batch-1"]))
        main.selection = .chat
        #expect(main.opening == nil)
    }

    @Test func skillsComeRightAfterTheMemoryAndOnlyWhenThereAreSome() throws {
        let main = try signedIn()
        let memory = try #require(main.destinations.firstIndex(of: .her(.memory)))
        #expect(main.destinations[memory + 1] == .her(.skills))
        main.useDemo(.macDemo(skills: false))
        #expect(!main.destinations.contains(.her(.skills)))
        #expect(main.destinations.contains(.her(.memory)))
    }

    @Test func projectsComeRightAfterTheFilesAndOnlyWhenThereAreSome() throws {
        let main = try signedIn()
        let files = try #require(main.destinations.firstIndex(of: .her(.files)))
        #expect(main.destinations[files + 1] == .her(.projects))
        main.useDemo(.macDemo(projects: false))
        #expect(!main.destinations.contains(.her(.projects)))
        #expect(main.destinations.contains(.her(.files)))
    }

    @Test func theChatOpensOneProjectAndLeavingForgetsIt() throws {
        let main = try signedIn()
        main.openProject("project-1")
        #expect(main.selection == .her(.projects))
        #expect(main.opening?.target == .project("project-1"))
        main.selection = .chat
        #expect(main.opening == nil)
    }

    @Test func aLineNamedInTheChatOpensInItsProjectAndLeavingForgetsIt() throws {
        let main = try signedIn()
        let place = ProjectLinePlace(projectId: "project-1", threadId: "thread-1")
        main.openProjectLine(place)
        #expect(main.selection == .her(.projects))
        #expect(main.opening?.target == .projectLine(place))
        main.selection = .chat
        #expect(main.opening == nil)
    }

    @Test func whatIsStillOwedComesRightAfterWhatWasDoneAndSaysWhatIsReady() throws {
        let main = try signedIn()
        let done = try #require(main.destinations.firstIndex(of: .her(.doneActions)))
        #expect(main.destinations[done + 1] == .her(.owed))
        #expect(main.badge(for: .her(.owed)) == .words(M.owedReadyCount(1)))
        main.useDemo(.macDemo(owed: OwedStore(items: [])))
        #expect(!main.destinations.contains(.her(.owed)))
        #expect(main.badge(for: .her(.owed)) == nil)
    }

    @Test func theChatOpensTheOwedThingItRecordedAndLeavingForgetsIt() throws {
        let main = try signedIn()
        main.openOwed(["owed-1"])
        #expect(main.selection == .her(.owed))
        #expect(main.opening?.target == .owed(["owed-1"]))
        main.selection = .chat
        #expect(main.opening == nil)
    }

    @Test func stepsOpenedInANarrowWindowTakeTheSidebarsPlaceAndGiveItBack() throws {
        let main = try signedIn()
        main.resized(to: DesignTokens.Mac.windowMinWidth)
        #expect(main.showsSidebar)
        main.side.showBackground()
        main.sideOpened()
        #expect(!main.showsSidebar)
        #expect(main.side.hasRoom)
        main.side.close()
        main.settleColumns()
        #expect(main.showsSidebar)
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
