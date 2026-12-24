import HimawariCore
import HimawariDesign
import SwiftUI

@MainActor
public protocol HerListening: AnyObject, Sendable {
    var hasVoiceprint: Bool { get }
    var isListening: Bool { get }
    func deleteVoiceprint() throws
    func stop()
}

public struct HerNow: Sendable {
    let mood: @MainActor @Sendable () -> AvatarMood
    let runningRounds: @MainActor @Sendable () -> Int

    public init(mood: @escaping @MainActor @Sendable () -> AvatarMood, runningRounds: @escaping @MainActor @Sendable () -> Int) {
        self.mood = mood
        self.runningRounds = runningRounds
    }

    static let quiet = HerNow(mood: { .idle }, runningRounds: { 0 })
}

public struct HerPage: View {
    static let screen = "her"

    enum Page: Hashable {
        case memory
        case settings
        case personalization
        case notifications
        case voice
        case dataAndApps
        case sense(SenseItem)
        case agent(String)
        case connectAgent
        case licenses
        case gmail
        case app(String)
        case addApp
        case devices
        case device(String)
        case approvals
        case allowances
        case allowance(String)
        case timers
        case timer(String)
        case mailbox
        case mailboxReceived
        case mailboxSent
        case mailboxSignature
        case mailboxLetter(String)
        case mailboxOwners
        case doneActions
        case doneAction(String)
        case doneActionBatch(String)
        case doneActionFile(String)
        case about
        case changelog
        case name
        case model
        case appearance
        case bubbleColor
        case chatText
        case serverStatus
        case memoryBackground
        case developer
        case developerScreen(DeveloperRoute)
        case yourData
        case exportData
        case importData
        case importPaste
        case importPreview
        case files
        case tasks
        case vault(VaultRoute)
        case permission(String)

        var screen: String {
            switch self {
            case .memory: "memory"
            case .settings: "settings"
            case .personalization: "personalization"
            case .notifications: "notifications"
            case .voice: "voice"
            case .dataAndApps: "data-and-apps"
            case .sense: "sense"
            case .agent: "agent"
            case .connectAgent: "connect-agent"
            case .licenses: "licenses"
            case .gmail: "gmail"
            case .app: "app"
            case .addApp: "add-app"
            case .devices: "devices"
            case .device: "device"
            case .approvals: "approvals"
            case .allowances: "allowances"
            case .allowance: "allowance"
            case .timers: "timers"
            case .timer: "timer"
            case .mailbox: "mailbox"
            case .mailboxReceived: "mailbox-received"
            case .mailboxSent: "mailbox-sent"
            case .mailboxSignature: "mailbox-signature"
            case .mailboxLetter: "mailbox-letter"
            case .mailboxOwners: "mailbox-owners"
            case .doneActions: "done-actions"
            case .doneAction: "done-action"
            case .doneActionBatch: "done-action-batch"
            case .doneActionFile: "done-action-file"
            case .about: "about"
            case .changelog: "changelog"
            case .name: "name"
            case .model: "model"
            case .appearance: "appearance"
            case .bubbleColor: "bubble-color"
            case .chatText: "chat-text"
            case .serverStatus: "server-status"
            case .memoryBackground: "memory-background"
            case .developer: "developer"
            case .developerScreen: "developer-screen"
            case .yourData: "your-data"
            case .exportData: "export-data"
            case .importData: "import-data"
            case .importPaste: "import-paste"
            case .importPreview: "import-preview"
            case .files: "files"
            case .tasks: "tasks"
            case .vault: "vault"
            case .permission: "permission"
            }
        }
    }

    @State private var workspace: HerWorkspace
    @State private var path: [Page]
    @State private var deletionOpen = false
    private let doors: HerDoors
    private let perceptionDeletion: ((@escaping () -> Void) -> AnyView)?
    private let doing: HerNow
    private let close: () -> Void

    public init(
        api: DeviceAPI,
        confirmKey: DeviceKeySigner,
        listening: (any HerListening)? = nil,
        actions: DeviceActionsModel? = nil,
        openListening: @escaping () -> Void = {},
        openVoiceprint: @escaping () -> Void = {},
        senses: HerSenses? = nil,
        perceptionDeletion: ((@escaping () -> Void) -> AnyView)? = nil,
        talk: @escaping (String) -> Void,
        close: @escaping () -> Void,
        removedThisDevice: @escaping () -> Void,
        unsentMessages: @escaping () -> Int? = { nil },
        passkeyCeremony: PasskeyCeremony? = nil,
        opensDevices: Bool = false,
        highlightsDevice: String? = nil,
        opensMemoryBatch: [String]? = nil,
        opensDoneActions: Bool = false,
        tasks: (() -> AnyView)? = nil,
        doing: HerNow? = nil,
        messageOpener: DeveloperMessageOpener? = nil
    ) {
        self.init(
            workspace: HerWorkspace(api: api, confirmKey: confirmKey, passkeyCeremony: passkeyCeremony),
            doors: HerDoors(
                actions: actions,
                listening: listening,
                openListening: openListening,
                openVoiceprint: openVoiceprint,
                senses: senses,
                talk: talk,
                openChat: close,
                removedThisDevice: removedThisDevice,
                unsentMessages: unsentMessages,
                highlightsDevice: highlightsDevice,
                opensMemoryBatch: opensMemoryBatch,
                tasks: tasks,
                messageOpener: messageOpener
            ),
            perceptionDeletion: perceptionDeletion,
            doing: doing ?? .quiet,
            path: opensDevices ? [.devices] : opensMemoryBatch != nil ? [.memory] : opensDoneActions ? [.doneActions] : [],
            close: close
        )
    }

    init(
        workspace: HerWorkspace,
        doors: HerDoors,
        perceptionDeletion: ((@escaping () -> Void) -> AnyView)? = nil,
        doing: HerNow = .quiet,
        path: [Page] = [],
        close: @escaping () -> Void = {}
    ) {
        _workspace = State(initialValue: workspace)
        _path = State(initialValue: path)
        self.doors = doors
        self.perceptionDeletion = perceptionDeletion
        self.doing = doing
        self.close = close
    }

    public var body: some View {
        NavigationStack(path: $path) {
            GroupedPage(closeSections: true) {
                Section {
                    HerPortrait(mood: doing.mood)
                }
                if let actions = doors.actions, actions.waitingCount > 0 {
                    Section {
                        NavigationLink(value: Page.approvals) {
                            HerLinkLabel(title: M.approvalsWaiting, icon: .hourglass, value: M.approvalsCount(actions.waitingCount))
                        }
                    }
                }
                HerEntryRows(groups: HerEntryGroup.onHerPage, workspace: workspace, doors: doors, doing: doing)
            }
            .navigationTitle(M.herPage)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(verbatim: " ").accessibilityHidden(true)
                }
            }
            #else
            .toolbar(removing: .title)
            #endif
            .refreshable { await load() }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.done, action: close)
                }
            }
            .measuresScrollHitches(Self.screen)
            .pausesAvatarWhileScrolling()
            .navigationDestination(for: Page.self) { page in
                HerDestination(page: page, workspace: workspace, doors: pageDoors, path: $path)
            }
        }
        .task { await load() }
        .sheet(isPresented: $deletionOpen) {
            perceptionDeletion?({ deletionOpen = false })
        }
        .onChange(of: path.isEmpty) { _, atRoot in
            if atRoot { Task { await workspace.recountVault() } }
        }
    }

    private var pageDoors: HerDoors {
        guard perceptionDeletion != nil else { return doors }
        var doors = doors
        doors.openDeletion = { deletionOpen = true }
        return doors
    }

    private func load() async {
        async let loaded: Void = workspace.load()
        await doors.actions?.refreshPermissions()
        await loaded
    }
}
