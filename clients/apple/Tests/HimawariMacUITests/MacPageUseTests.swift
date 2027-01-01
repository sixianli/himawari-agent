#if os(macOS)
import AppKit
import HimawariChat
import HimawariCore
@testable import HimawariDesign
@testable import HimawariManage
@testable import HimawariMacUI
import SwiftUI
import Synchronization
import Testing

private final class WaitingServer: DeviceTransport, Sendable {
    private let decisions = Mutex<[JSONValue]>([])

    var decided: [JSONValue] { decisions.withLock { $0 } }

    func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        guard path != ManageGateway.challengePath else {
            return DeviceResponse(status: 200, body: Data(#"{"challenge":"nonce-1"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        let payload: String
        switch body["type"] {
        case .string("waiting.read"):
            payload = #"{"count":1,"agents":[],"projects":[{"connectionId":"c1","connectionName":"Claude Code","projectId":"p1","projectName":"博客","notes":2,"createdAt":"2026-12-22T01:00:00.000Z"}]}"#
        case .string("waiting.handled.read"):
            payload = #"{"batches":[],"projects":[]}"#
        default:
            if let decision = body["payload"] { decisions.withLock { $0.append(decision) } }
            payload = "{}"
        }
        return DeviceResponse(status: 200, body: Data(#"{"payload":\#(payload)}"#.utf8))
    }
}

@MainActor
@Observable
private final class Asked {
    var line: String?
    var shown: [String] = []
}

@MainActor
@Suite(.serialized, .timeLimit(.minutes(2))) struct MacPageUseTests {
    private static let detailLeft = DesignTokens.Mac.sidebarWidth + DesignTokens.Mac.listWidth + DesignTokens.Mac.detailPaddingX
    private static let firstButton = [30, 50].map { detailLeft + $0 }

    @Test func aSkillOpenedFromTheChatIsTheOneChangedInTheChat() async throws {
        let chat = ChatStore.demo(DemoChatFixtures.answered())
        let main = try MacDemo.signedInMac(chat: chat) { _, _ in .demo(empty: true) }
        main.useDemo(.macDemo())
        let skill = try #require(SkillShelf.demo().skills.first { $0.name == SkillShelf.documentsName })
        main.openSkill(skill.name)
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let asked = try await screen.keepClicking(at: Self.firstButton, keepingSheets: false) { main.selection == .chat }
        if !asked { screen.describe() }
        try #require(asked, "nothing on the page of a skill leads back to the chat")
        #expect(chat.drafts.draft(in: DemoChatFixtures.osakaThreadId).text == M.skillEditDraft(skill.title))
    }

    @Test func whatAnAgentSentIsAnsweredOnTheWaitingPageEvenWhenNoStepWaits() async throws {
        let server = WaitingServer()
        let actions = DeviceActionsModel(pending: [], handled: [], abilityStore: AbilitiesDemoServer.store([]), permissions: [], waiting: WaitingStore(gateway: ManageGateway(transport: server)))
        await actions.refresh()
        let main = try MacDemo.signedInMac(chat: .demo(DemoChatFixtures.answered())) { _, _ in actions }
        main.useDemo(.macDemo())
        #expect(main.destinations.contains(.her(.approvals)))
        main.openApprovals()
        let screen = MacScreen(MacDemo.mainWindow(main))
        defer { screen.close() }
        let answered = try await screen.keepClicking(at: Self.firstButton, keepingSheets: false) { !server.decided.isEmpty }
        if !answered { screen.describe() }
        #expect(answered, "the badge counts what an agent sent, but the page has no way to answer it")
        #expect(server.decided.first == .object(["connectionId": .string("c1"), "projectId": .string("p1"), "approve": .bool(true)]))
    }

    @Test func aChangedLineOfAProjectAsksWhatItShouldBeRightThereAndSaysNothingYet() async throws {
        var said: [String] = []
        let shown = Mutex(0)
        let popovers = NotificationCenter.default.addObserver(forName: NSPopover.didShowNotification, object: nil, queue: nil) { _ in shown.withLock { $0 += 1 } }
        defer { NotificationCenter.default.removeObserver(popovers) }
        let page = ProjectChangesPage(store: ProjectsDemo.store(), projectId: ProjectsDemo.done, projectName: "家庭账本", source: .version(2), links: ProjectLinks(say: { said.append($0) }))
        let screen = MacScreen(PaneStack { page }.frame(width: DesignTokens.Mac.windowMinWidth, height: DesignTokens.Mac.windowMinHeight))
        defer { screen.close() }
        let asked = try await screen.keepClicking(at: [DesignTokens.Mac.windowMinWidth / 2], keepingSheets: false) { shown.withLock { $0 } > 0 }
        if !asked { screen.describe() }
        #expect(asked, "clicking a changed line of a project does nothing on the Mac")
        #expect(said.isEmpty)
    }

    @Test func aChangedThingLeadsToItsLaterChangeInTheSameWindow() async throws {
        func entry(_ id: String, _ minute: Double, _ undo: DoneAction.Undo, about: String) -> DoneAction {
            DoneAction(entryId: id, threadId: "t", tool: "calendar_update", detail: DoneAction.Detail(zh: "改一条日程", en: "Change an event", ja: "予定を変更"), state: .done, undo: undo, createdAt: Date(timeIntervalSince1970: minute * 60), about: about)
        }
        let snapshot = DoneActionsSnapshot(
            entries: [entry("unrelated", 3, .available, about: "b"), entry("later", 2, .available, about: "a"), entry("first", 1, .changed, about: "a")],
            holdSeconds: 0,
            holdChoices: [],
            generatedAt: Date(timeIntervalSince1970: 240)
        )
        let undone = Mutex<[String]>([])
        let store = DoneActionsStore(snapshot: snapshot, after: { ids, _ in
            undone.withLock { $0 += ids }
            return snapshot
        })
        let screen = MacScreen(
            MacDoneActionsPage(store: store, files: OwnerFilesStore(files: []))
                .frame(width: DesignTokens.Mac.windowWidth, height: DesignTokens.Mac.windowHeight)
        )
        defer { screen.close() }
        for y in stride(from: screen.host.bounds.height, to: MacScreen.composerTop, by: -MacScreen.clickEvery) {
            try screen.click(NSPoint(x: DesignTokens.Mac.listWidth / 2, y: y))
            try await Task.sleep(for: .milliseconds(20))
        }
        let buttons = [30, 50].map { DesignTokens.Mac.listWidth + DesignTokens.Mac.detailPaddingX + $0 }
        let reached = try await screen.keepClicking(at: buttons, keepingSheets: false, leavingTop: MacScreen.detailWords) { undone.withLock { !$0.isEmpty } }
        if !reached { screen.describe() }
        #expect(undone.withLock { $0.first } == "later", "the changed thing does not lead to its later change")
    }

    @Test func aMenuThatOpensAfterTheClickReturnedIsClosedAgain() async throws {
        let screen = MacScreen(
            Menu {
                Button("one") {}
            } label: {
                Color.gray.frame(width: 200, height: 200)
            }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .buttonStyle(.plain)
            .fixedSize()
        )
        defer { screen.close() }
        let before = OpenedMenus.closed
        #expect(try await screen.keepClicking(at: [100], keepingSheets: false) { OpenedMenus.closed > before })
    }

    @Test func aLineNamedInAProjectOpensInThatPaneOnce() async throws {
        let asked = Asked()
        let screen = MacScreen(
            PaneStack {
                Color.clear.pageDestination(item: Binding(get: { asked.line }, set: { asked.line = $0 })) { line in
                    Color.clear.onAppear { asked.shown.append(line) }
                }
            }
            .frame(width: DesignTokens.Mac.windowMinWidth, height: DesignTokens.Mac.windowMinHeight)
        )
        defer { screen.close() }
        try await Task.sleep(for: .milliseconds(300))
        #expect(asked.shown.isEmpty)
        asked.line = "thread-1"
        for _ in 0..<20 where asked.shown.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
        #expect(asked.shown == ["thread-1"])
        #expect(asked.line == nil)
    }

    @Test func aListKeepsItsWidthWhileTheWindowGrowsPastItsRows() async throws {
        let rows = (1...12).map { "第 \($0) 行，字多得要换成两行才放得下，窗口高一点它就全看得见" }
        var widths: Set<CGFloat> = []
        let screen = MacScreen(
            ListAndDetail(rows, selection: .constant(nil)) {
                ForEach(rows, id: \.self) { row in
                    ListedRow(row) { ListedTitle(row) }
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { widths.insert($0) }
                }
            } detail: { Text($0) } nothing: { EmptyView() }
                .frame(minWidth: DesignTokens.Mac.listAndDetailMinWidth, minHeight: 200)
        )
        defer { screen.close() }
        for height in stride(from: 300, through: 900, by: 20) {
            screen.window.setContentSize(NSSize(width: DesignTokens.Mac.listAndDetailMinWidth, height: CGFloat(height)))
            screen.host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(30))
        }
        #expect(widths.count == 1, "the scroller came and went and the rows were \(widths) wide, which can go round until AppKit gives up")
    }

    @Test func whatIsKeptAtTheFootOfAListStaysInTheWindowHoweverManyRowsAreAbove() async throws {
        var feet: [Int: CGRect] = [:]
        let height: CGFloat = 600
        for count in [3, 56, 200] {
            let screen = MacScreen(
                ListAndDetail(Array(0...count), selection: .constant(0)) {
                    ForEach(1...count, id: \.self) { row in ListedRow(row) { ListedTitle("第 \(row) 行") } }
                } footer: {
                    ListFooter { ListedRow(0) { ListedTitle("回收站") } }
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("page")) } action: { feet[count] = $0 }
                } detail: { Text("\($0)") } nothing: { EmptyView() }
                    .frame(width: DesignTokens.Mac.listAndDetailMinWidth, height: height)
                    .coordinateSpace(.named("page"))
            )
            defer { screen.close() }
            for _ in 0..<50 where feet[count] == nil { try await Task.sleep(for: .milliseconds(20)) }
        }
        let foot = try #require(feet[3])
        #expect(feet[56] == foot && feet[200] == foot, "the row at the foot moved with the rows above it: \(feet)")
        #expect(foot.height > 0 && abs(foot.maxY - height) <= 1, "the row at the foot is not at the bottom of the page: \(foot)")
    }
}
#endif
