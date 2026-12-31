#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

public enum HerSection: String, CaseIterable, Hashable, Sendable {
    case approvals
    case timers
    case tasks
    case doneActions
    case owed
    case soul
    case memory
    case skills
    case files
    case projects
    case mailbox
    case phone
    case developer

    public enum Group: CaseIterable, Sendable {
        case waiting
        case things
        case operating
    }

    public var group: Group {
        switch self {
        case .approvals: .waiting
        case .developer: .operating
        default: .things
        }
    }

    var entry: HerEntry? {
        switch self {
        case .approvals: nil
        case .timers: .ahead
        case .tasks: .past
        case .doneActions: .past
        case .owed: .ahead
        case .soul: .soul
        case .memory: .memory
        case .skills: .skills
        case .files: .files
        case .projects: .projects
        case .mailbox: .mailbox
        case .phone: .phone
        case .developer: .developer
        }
    }

    public var title: String {
        switch self {
        case .approvals: L.text("approval.title")
        case .tasks: M.tasksTitle
        case .timers: M.timersTitle
        case .doneActions: M.doneActionsTitle
        case .owed: M.owedTitle
        default: entry?.title ?? ""
        }
    }

    public var icon: IconName {
        switch self {
        case .approvals: .hourglass
        case .tasks: .listCheck
        case .owed: .receipt
        default: entry?.icon ?? .hourglass
        }
    }
}

public enum HerSettingsTab: String, CaseIterable, Hashable, Sendable {
    case personalization
    case notifications
    case dataAndApps
    case safety
    case about

    public var title: String {
        switch self {
        case .personalization: M.personalizationTitle
        case .notifications: M.notificationsTitle
        case .dataAndApps: M.dataAndAppsTitle
        case .safety: M.safetyTitle
        case .about: M.aboutTitle
        }
    }

    public var icon: IconName {
        switch self {
        case .personalization: .user
        case .notifications: .bell
        case .dataAndApps: .apps
        case .safety: .lock
        case .about: .infoCircle
        }
    }

    var page: HerPage.Page? {
        switch self {
        case .personalization: .personalization
        case .notifications: .notifications
        case .dataAndApps: .dataAndApps
        case .safety: nil
        case .about: .about
        }
    }
}

extension HerWorkspace {
    public func sections(doors: HerDoors) -> [HerSection] {
        HerSection.allCases.filter { section in
            switch section {
            case .approvals: (doors.actions?.waitingCount ?? 0) > 0
            case .timers: timers.phase != .unsupported
            case .tasks: doors.work != nil
            case .doneActions: doneActions.phase != .unsupported
            case .owed: owed.everOwed
            default: section.entry.map { isAvailable($0, doors: doors) } ?? false
            }
        }
    }
}

public struct HerSectionView: View {
    private let section: HerSection
    private let workspace: HerWorkspace
    private let doors: HerDoors

    public init(section: HerSection, workspace: HerWorkspace, doors: HerDoors) {
        self.section = section
        self.workspace = workspace
        self.doors = doors
    }

    public var body: some View {
        content
            .navigationTitle(section.title)
            .environment(\.heldFileStore, workspace.files)
            .environment(\.herInSidebar, true)
    }

    @ViewBuilder
    private var content: some View {
        switch section {
        case .approvals:
            if let actions = doors.actions {
                MacApprovalsPage(model: actions, openChat: doors.openChat)
            }
        case .soul:
            MacSoulPage(store: workspace.soul, openApprovals: doors.openApprovals)
        case .memory:
            MacMemoryPage(store: workspace.memory, opening: doors.opening?.memoryOpening)
        case .skills:
            MacSkillsPage(store: workspace.skills, connections: workspace.connections, opening: doors.opening, talk: doors.talk)
        case .files:
            MacFilesPage(store: workspace.files)
        case .projects:
            MacProjectsPage(store: workspace.projects, links: doors.projectLinks, opening: doors.opening)
        case .tasks:
            doors.work?.rounds()
        case .doneActions:
            MacDoneActionsPage(store: workspace.doneActions, files: workspace.files)
        case .owed:
            MacOwedPage(store: workspace.owed, messageOpener: doors.messageOpener, opening: doors.opening)
        case .timers:
            MacTimersPage(store: workspace.timers)
        case .mailbox:
            MacMailboxPage(store: workspace.mailbox)
        case .phone:
            MacPhonePage(store: workspace.phone)
        case .developer:
            HerPageStack(workspace: workspace, doors: doors, inSettings: false) { path in
                HerDestination(page: .developer, workspace: workspace, doors: doors, path: path)
            }
        }
    }
}

public struct HerSettingsPane: View {
    private let tab: HerSettingsTab
    private let workspace: HerWorkspace
    private let doors: HerDoors

    public init(tab: HerSettingsTab, workspace: HerWorkspace, doors: HerDoors) {
        self.tab = tab
        self.workspace = workspace
        self.doors = doors
    }

    public var body: some View {
        HerPageStack(workspace: workspace, doors: doors, inSettings: true) { path in
            if let page = tab.page {
                HerDestination(page: page, workspace: workspace, doors: doors, path: path)
            } else {
                GroupedPage(M.safetyTitle) {
                    ForEach([[HerEntry.passwords, .noMoreAsking], [.yourData, .devices]], id: \.self) { entries in
                        Section {
                            ForEach(entries.filter { workspace.isAvailable($0, doors: doors) }, id: \.self) { entry in
                                NavigationLink(value: entry.page) {
                                    HerEntryLabel(entry: entry) { nil }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private struct HerPageStack<Root: View>: View {
    let workspace: HerWorkspace
    let doors: HerDoors
    let inSettings: Bool
    @ViewBuilder let root: (Binding<[HerPage.Page]>) -> Root
    @State private var path: [HerPage.Page]

    init(workspace: HerWorkspace, doors: HerDoors, inSettings: Bool, @ViewBuilder root: @escaping (Binding<[HerPage.Page]>) -> Root) {
        self.workspace = workspace
        self.doors = doors
        self.inSettings = inSettings
        self.root = root
        _path = State(initialValue: inSettings ? doors.opening?.pages ?? [] : [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            root($path)
                .ownPageHeader()
                .navigationDestination(for: HerPage.Page.self) { page in
                    HerDestination(page: page, workspace: workspace, doors: doors, path: $path)
                }
        }
        .environment(\.pageHeaderPlace, inSettings ? .settings : .window)
        .onChange(of: doors.opening) { _, asked in
            if inSettings, let asked { path = asked.pages }
        }
        .environment(\.herInSidebar, true)
    }
}
#endif
