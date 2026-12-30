#if os(macOS)
import Foundation
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import HimawariShell
import Observation

public enum MacDestination: Hashable, Sendable {
    case chat
    case her(HerSection)

    var title: String {
        switch self {
        case .chat: L.text("sidebar.chat")
        case .her(let section): section.title
        }
    }

    var icon: IconName {
        switch self {
        case .chat: .message2
        case .her(let section): section.icon
        }
    }
}

enum MacBadge: Equatable {
    case count(Int)
    case words(String)
}

@MainActor
@Observable
public final class MacMainModel {
    public var selection: MacDestination = .chat {
        didSet {
            if let opening, selection != Self.place(of: opening) { self.opening = nil }
            settleColumns()
        }
    }
    var settingsTab: MacSettingsTab = .general
    private(set) var opening: HerOpening?
    public private(set) var workspace: HerWorkspace?
    private(set) var columns = MacColumns()
    let side = ChatSide()
    private var foundThreadId: String?
    @ObservationIgnored let app: AppModel
    @ObservationIgnored var showSettings: (MacSettingsTab) -> Void = { _ in }
    @ObservationIgnored private var workspaceOrigin: String?

    init(app: AppModel) {
        self.app = app
    }

    #if DEBUG
    func useDemo(_ workspace: HerWorkspace) {
        self.workspace = workspace
    }
    #endif

    var isSignedIn: Bool { app.phase == .active && app.chat != nil }

    var mainThreadId: String? { foundThreadId ?? app.deviceStore.flatMap(MainThreadLookup.remembered) }

    var doors: HerDoors {
        app.macDoors(
            threadId: mainThreadId,
            talk: { [weak self] in self?.talk($0) },
            openChat: { [weak self] in self?.selection = .chat },
            opening: opening,
            chatDoors: chatDoors
        )
    }

    var chatDoors: MacChatDoors {
        MacChatDoors(
            approvals: { [weak self] in self?.openApprovals() },
            memoryBatch: { [weak self] in self?.openMemoryBatch($0) },
            models: { [weak self] in self?.openModels() },
            soul: { [weak self] in self?.openSoul() },
            skill: { [weak self] in self?.openSkill($0) },
            owed: { [weak self] in self?.openOwed($0) },
            project: { [weak self] in self?.openProject($0) },
            projectLine: { [weak self] in self?.openProjectLine($0) }
        )
    }

    var herGroups: [[HerSection]] {
        guard isSignedIn, let workspace else { return [] }
        let available = workspace.sections(doors: doors)
        return HerSection.Group.allCases
            .map { group in available.filter { $0.group == group } }
            .filter { !$0.isEmpty }
    }

    var destinations: [MacDestination] {
        isSignedIn ? [.chat] + herGroups.joined().map(MacDestination.her) : []
    }

    func badge(for destination: MacDestination) -> MacBadge? {
        switch destination {
        case .her(.approvals):
            let waiting = app.actions?.waitingCount ?? 0
            return waiting > 0 ? .count(waiting) : nil
        case .her(.tasks):
            let running = mainThreadId.flatMap { app.chat?.ongoing(in: $0).jobs.count } ?? 0
            return running > 0 ? .words(L.format("sidebar.tasks.running", running)) : nil
        case .her(.mailbox):
            return workspace?.mailboxPausedWords.map(MacBadge.words)
        case .her(.phone):
            return workspace?.phoneOffWords.map(MacBadge.words)
        case .her(.owed):
            return workspace?.owedReadyWords.map(MacBadge.words)
        default:
            return nil
        }
    }

    func foundThread(_ threadId: String) {
        if foundThreadId != threadId { foundThreadId = threadId }
    }

    func mainThread() async throws -> String {
        if let mainThreadId { return mainThreadId }
        let found = try await app.api.mainThread().threadId
        foundThread(found)
        return found
    }

    func leaveWhatIsGone() {
        guard workspace != nil, !destinations.contains(selection) else { return }
        selection = .chat
    }

    var showsSidebar: Bool {
        get { columns.showsSidebar }
        set {
            columns.setSidebar(shown: newValue)
            syncSide()
        }
    }

    func resized(to width: CGFloat) {
        guard width != columns.width else { return }
        columns.resize(to: width)
        syncSide()
    }

    func sideOpened() {
        guard selection == .chat else { return }
        columns.openInspector()
        syncSide()
    }

    func settleColumns() {
        columns.show(selection == .chat ? .chat : .listAndDetail, inspectorOpen: selection == .chat && side.isOpen)
        syncSide()
    }

    private func syncSide() {
        let room = columns.showsInspector || !side.isOpen
        if side.hasRoom != room { side.hasRoom = room }
    }

    func talk(_ text: String) {
        app.chat?.drafts.add(text, to: mainThreadId)
        selection = .chat
    }

    func openApprovals() {
        selection = .her(.approvals)
    }

    func openMemoryBatch(_ batchIds: [String]) {
        open(.memoryBatch(batchIds))
    }

    func openSkill(_ name: String) {
        open(.skill(name))
    }

    func openProject(_ projectId: String) {
        open(.project(projectId))
    }

    func openProjectLine(_ place: ProjectLinePlace) {
        open(.projectLine(place))
    }

    func openOwed(_ itemIds: [String]) {
        open(.owed(itemIds))
    }

    func openSoul() {
        selection = .her(.soul)
    }

    func openModels() {
        opening = HerOpening(.models)
        showSettings(.her(.personalization))
    }

    private func open(_ target: HerOpening.Target) {
        let opening = HerOpening(target)
        self.opening = opening
        if let place = Self.place(of: opening) { selection = place }
    }

    private static func place(of opening: HerOpening) -> MacDestination? {
        switch opening.target {
        case .approvals: .her(.approvals)
        case .memoryBatch: .her(.memory)
        case .skill: .her(.skills)
        case .project, .projectLine: .her(.projects)
        case .soul: .her(.soul)
        case .tasks: .her(.tasks)
        case .owed: .her(.owed)
        case .devices, .dataExport, .models: nil
        }
    }

    func go(to destination: MacDestination) {
        guard destinations.contains(destination) else { return }
        selection = destination
    }

    func syncWithSignIn() async {
        guard isSignedIn else {
            workspace = nil
            workspaceOrigin = nil
            foundThreadId = nil
            side.close()
            selection = .chat
            return
        }
        let origin = app.api.http.currentCredentials.map { "\($0.origin.absoluteString)#\($0.deviceId)" }
        guard workspace == nil || origin != workspaceOrigin else { return }
        let workspace = HerWorkspace(api: app.api, confirmKey: app.confirmKey, passkeyCeremony: app.passkeyCeremony)
        self.workspace = workspace
        workspaceOrigin = origin
        await workspace.load()
        leaveWhatIsGone()
    }
}
#endif
