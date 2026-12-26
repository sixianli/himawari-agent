#if os(macOS)
import Foundation
import HimawariCore
import HimawariManage
import HimawariShell
import Observation

public enum MacDestination: Hashable, Sendable {
    case chat
    case her(HerSection)

    static let sidebarSections: [HerSection] = [.approvals, .memory, .timers, .personalization, .notifications, .passwords, .noMoreAsking]
}

@MainActor
@Observable
public final class MacMainModel {
    public var selection: MacDestination? = .chat {
        didSet {
            if selection != .her(.owed) { openedOwed = nil }
            if selection != .her(.memory) { openedMemoryBatch = nil }
            if selection != .her(.personalization) {
                opensModels = false
                openedSkill = nil
            }
        }
    }
    private(set) var openedMemoryBatch: [String]?
    private(set) var opensModels = false
    private(set) var openedSkill: String?
    private(set) var openedOwed: [String]?
    public private(set) var workspace: HerWorkspace?
    public private(set) var passkeys: PasskeyStore?
    private static let openedFromChat: Set<MacDestination> = [.her(.doneActions), .her(.owed)]
    @ObservationIgnored let app: AppModel
    @ObservationIgnored private var workspaceOrigin: String?

    init(app: AppModel) {
        self.app = app
    }

    var isSignedIn: Bool { app.phase == .active && app.chat != nil }

    var herDestinations: [HerSection] {
        guard let workspace else { return [] }
        return MacDestination.sidebarSections.filter { workspace.isAvailable($0, actions: app.actions) }
    }

    var herGroups: [[HerSection]] {
        var groups: [[HerSection]] = []
        for section in herDestinations {
            if let last = groups.last?.last, last.group == section.group {
                groups[groups.count - 1].append(section)
            } else {
                groups.append([section])
            }
        }
        return groups
    }

    var destinations: [MacDestination] {
        isSignedIn ? [.chat] + herDestinations.map(MacDestination.her) : []
    }

    var sidebarSelection: MacDestination? {
        get { selection.flatMap { $0 == .chat || destinations.contains($0) ? $0 : nil } }
        set { if let newValue { selection = newValue } }
    }

    var settingsSections: [HerSection] {
        guard let workspace else { return [] }
        return [HerSection.about, .developer].filter { workspace.isAvailable($0, actions: app.actions) }
    }

    func badge(for destination: MacDestination) -> Int {
        guard destination == .her(.approvals) else { return 0 }
        return app.actions?.waitingCount ?? 0
    }

    func talk(_ text: String) {
        app.chat?.drafts.add(text, to: app.deviceStore.flatMap(MainThreadLookup.remembered))
        selection = .chat
    }

    func openApprovals() {
        selection = .her(.approvals)
    }

    func openMemoryBatch(_ batchIds: [String]) {
        forgetsOpenedPage()
        openedMemoryBatch = batchIds
        selection = .her(.memory)
    }

    func openModels() {
        forgetsOpenedPage()
        opensModels = true
        selection = .her(.personalization)
    }

    func openDoneActions() {
        selection = .her(.doneActions)
    }

    func openOwed(_ itemIds: [String]) {
        openedOwed = itemIds
        selection = .her(.owed)
    }

    func openSkill(_ name: String) {
        forgetsOpenedPage()
        openedSkill = name
        selection = .her(.personalization)
    }

    private func forgetsOpenedPage() {
        openedMemoryBatch = nil
        opensModels = false
        openedSkill = nil
    }

    func go(to destination: MacDestination) {
        guard destinations.contains(destination) else { return }
        selection = destination
    }

    func syncWithSignIn() async {
        guard isSignedIn else {
            workspace = nil
            passkeys = nil
            workspaceOrigin = nil
            selection = .chat
            return
        }
        let origin = app.api.http.currentCredentials.map { "\($0.origin.absoluteString)#\($0.deviceId)" }
        guard workspace == nil || origin != workspaceOrigin else { return }
        let workspace = HerWorkspace(api: app.api, confirmKey: app.confirmKey)
        self.workspace = workspace
        passkeys = app.passkeyCeremony.map { PasskeyStore(api: app.api, ceremony: $0) }
        workspaceOrigin = origin
        await workspace.load()
        if let selection, !Self.openedFromChat.contains(selection), !destinations.contains(selection) { self.selection = .chat }
    }
}
#endif
