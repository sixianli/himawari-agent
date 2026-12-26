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
        case skills
        case skill(String)
        case skillText(String)
        case skillFile(String, String)
        case skillVersions(String)
        case skillVersion(String, Int)
        case skillTrial(String)
        case skillTrialWork(String)
        case skillImport
        case skillImportSkill(String)
        case skillImportFile(String, String)
        case skillPackage(String)
        case addSkillApp(String, String)
        case personalization
        case notifications
        case voice
        case dataAndApps
        case sense(SenseItem)
        case agent(String)
        case connectAgent
        case licenses
        case agentMemories(String)
        case memoryItem(String)
        case gmail
        case app(String)
        case addApp
        case chatApp(String)
        case devices
        case device(String)
        case approvals
        case waitingAgent(WaitingAgent)
        case handledBatch(HandledAgentBatch)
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
        case mailboxAccounts
        case mailboxAccount(String)
        case doneActions
        case doneAction(String)
        case doneActionBatch(String)
        case doneActionFile(String)
        case owed
        case owedThing(String)
        case owedPast
        case about
        case changelog
        case name
        case model
        case refusedModels
        case refusedModel(String)
        case modelJobs
        case modelJob(String)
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
        case projects
        case project(String)
        case tasks
        case vault(VaultRoute)
        case permission(String)

        var screen: String {
            switch self {
            case .memory: "memory"
            case .settings: "settings"
            case .skills: "skills"
            case .skill: "skill"
            case .skillText: "skill-text"
            case .skillFile: "skill-file"
            case .skillVersions: "skill-versions"
            case .skillVersion: "skill-version"
            case .skillTrial: "skill-trial"
            case .skillTrialWork: "skill-trial-work"
            case .skillImport: "skill-import"
            case .skillImportSkill: "skill-import-skill"
            case .skillImportFile: "skill-import-file"
            case .skillPackage: "skill-package"
            case .addSkillApp: "add-app"
            case .personalization: "personalization"
            case .notifications: "notifications"
            case .voice: "voice"
            case .dataAndApps: "data-and-apps"
            case .sense: "sense"
            case .agent: "agent"
            case .connectAgent: "connect-agent"
            case .licenses: "licenses"
            case .agentMemories: "agent-memories"
            case .memoryItem: "memory-item"
            case .gmail: "gmail"
            case .app: "app"
            case .addApp: "add-app"
            case .chatApp: "chat-app"
            case .devices: "devices"
            case .device: "device"
            case .approvals: "approvals"
            case .waitingAgent: "waiting-agent"
            case .handledBatch: "handled-batch"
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
            case .mailboxAccounts: "mailbox-accounts"
            case .mailboxAccount: "mailbox-account"
            case .doneActions: "done-actions"
            case .doneAction: "done-action"
            case .doneActionBatch: "done-action-batch"
            case .doneActionFile: "done-action-file"
            case .owed: "owed"
            case .owedThing: "owed-thing"
            case .owedPast: "owed-past"
            case .about: "about"
            case .changelog: "changelog"
            case .name: "name"
            case .model: "model"
            case .refusedModels: "refused-models"
            case .refusedModel: "refused-model"
            case .modelJobs: "model-jobs"
            case .modelJob: "model-job"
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
            case .projects: "projects"
            case .project: "project"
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
        opening: HerOpening? = nil,
        tasks: (() -> AnyView)? = nil,
        projectLinks: ProjectLinks? = nil,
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
                opening: opening,
                tasks: tasks,
                projectLinks: projectLinks,
                messageOpener: messageOpener
            ),
            perceptionDeletion: perceptionDeletion,
            doing: doing ?? .quiet,
            path: opening?.pages ?? [],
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
        MainWork.shared.note("her-view")
        return NavigationStack(path: $path) {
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
        .rereadsOnReturn { await workspace.rereadSettings() }
        .sheet(isPresented: $deletionOpen) {
            perceptionDeletion?({ deletionOpen = false })
        }
        .onChange(of: doors.opening) { _, asked in
            if let asked { path = asked.pages }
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
        await doors.actions?.refresh()
        await loaded
    }
}
