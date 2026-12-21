#if os(macOS)
import Foundation
import HimawariCore
import HimawariManage
import HimawariShell
import Observation

public enum MacDestination: Hashable, Sendable {
    case chat
    case her(HerSection)

    static let sidebarSections: [HerSection] = [.approvals, .personalization, .notifications, .timers, .passwords, .noMoreAsking]
}

struct ChatDraft: Equatable {
    var text = ""
    var id = UUID()
}

@MainActor
@Observable
public final class MacMainModel {
    public var selection: MacDestination? = .chat {
        didSet { if selection != .her(.personalization) { openedSkill = nil } }
    }
    private(set) var draft = ChatDraft()
    private(set) var openedSkill: String?
    public private(set) var workspace: HerWorkspace?
    public private(set) var passkeys: PasskeyStore?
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

    var settingsSections: [HerSection] {
        guard let workspace else { return [] }
        return [HerSection.about, .developer].filter { workspace.isAvailable($0, actions: app.actions) }
    }

    func badge(for destination: MacDestination) -> Int {
        guard destination == .her(.approvals) else { return 0 }
        return app.actions?.waitingCount ?? 0
    }

    func talk(_ text: String) {
        draft = ChatDraft(text: text)
        selection = .chat
    }

    func openSkill(_ name: String) {
        openedSkill = name
        selection = .her(.personalization)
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
        if let selection, !destinations.contains(selection) { self.selection = .chat }
    }
}
#endif
