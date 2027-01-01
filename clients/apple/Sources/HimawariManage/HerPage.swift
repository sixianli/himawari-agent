import HimawariCore
import HimawariDesign
import SwiftUI

@MainActor
public protocol HerListening: AnyObject, Sendable {
    var hasVoiceprint: Bool { get }
    var voiceprintIsOld: Bool { get }
    var isListening: Bool { get }
    func deleteVoiceprint() throws
    func stop()
}

public struct HerNow: Sendable {
    let mood: @MainActor @Sendable () -> AvatarMood

    public init(mood: @escaping @MainActor @Sendable () -> AvatarMood) {
        self.mood = mood
    }

    static let quiet = HerNow(mood: { .idle })
}

enum HerPast: Hashable {
    case matters
    case changes
}

public struct HerPage: View {
    enum Root {
        case himawari
        case tasks

        var screen: String {
            switch self {
            case .himawari: "her"
            case .tasks: "tasks-now"
            }
        }
    }

    enum Page: Hashable {
        case soul
        case soulVersions
        case soulVersion(Int)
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
        case addAppByUrl
        case appClient(AppClientRequest)
        case chatApp(String)
        case devices
        case device(String)
        case approvals
        case handledApprovals
        case waitingAgent(WaitingAgent)
        case handledBatch(HandledAgentBatch)
        case allowances
        case allowance(String)
        case ahead
        case past(HerPast)
        case timer(String)
        case mailbox
        case mailboxReceived
        case mailboxSent
        case mailboxSignature
        case mailboxLetter(String)
        case mailboxOwners
        case mailboxAccounts
        case mailboxAccount(String)
        case phone
        case phoneCalls
        case phoneCall(String)
        case phoneShops
        case phoneLimit
        case finishedMatter(String)
        case doneAction(String)
        case doneActionBatch(String)
        case doneActionFile(String)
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
        case memoryTidyUps
        case developer
        case developerScreen(DeveloperRoute)
        case yourData
        case exportData
        case chatDays
        case chatTrash
        case trashedChat(TrashedChat)
        case deleteAccount
        case importData
        case importPaste
        case importPreview
        case files
        case projects
        case project(String)
        case projectLine(ProjectLinePlace)
        case vault(VaultRoute)
        case permission(String)
        case phoneFolders
        case phoneFolder(String)
        case macMessages
        case macFolders

        var readsOpening: Bool {
            switch self {
            case .memory, .devices, .approvals: true
            default: false
            }
        }

        var screen: String {
            switch self {
            case .soul: "soul"
            case .soulVersions: "soul-versions"
            case .soulVersion: "soul-version"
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
            case .addAppByUrl: "add-app-by-url"
            case .appClient: "app-client"
            case .chatApp: "chat-app"
            case .devices: "devices"
            case .device: "device"
            case .approvals: "approvals"
            case .handledApprovals: "handled-approvals"
            case .waitingAgent: "waiting-agent"
            case .handledBatch: "handled-batch"
            case .allowances: "allowances"
            case .allowance: "allowance"
            case .ahead: "ahead"
            case .past(.matters): "past-matters"
            case .past(.changes): "past-changes"
            case .timer: "timer"
            case .mailbox: "mailbox"
            case .mailboxReceived: "mailbox-received"
            case .mailboxSent: "mailbox-sent"
            case .mailboxSignature: "mailbox-signature"
            case .mailboxLetter: "mailbox-letter"
            case .mailboxOwners: "mailbox-owners"
            case .mailboxAccounts: "mailbox-accounts"
            case .mailboxAccount: "mailbox-account"
            case .phone: "phone"
            case .phoneCalls: "phone-calls"
            case .phoneCall: "phone-call"
            case .phoneShops: "phone-shops"
            case .phoneLimit: "phone-limit"
            case .finishedMatter: "finished-matter"
            case .doneAction: "done-action"
            case .doneActionBatch: "done-action-batch"
            case .doneActionFile: "done-action-file"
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
            case .memoryTidyUps: "memory-tidy-ups"
            case .developer: "developer"
            case .developerScreen: "developer-screen"
            case .yourData: "your-data"
            case .exportData: "export-data"
            case .chatDays: "chat-days"
            case .chatTrash: "chat-trash"
            case .trashedChat: "trashed-chat"
            case .deleteAccount: "delete-account"
            case .importData: "import-data"
            case .importPaste: "import-paste"
            case .importPreview: "import-preview"
            case .files: "files"
            case .projects: "projects"
            case .project: "project"
            case .projectLine: "project-line"
            case .vault: "vault"
            case .permission: "permission"
            case .phoneFolders: "phone-folders"
            case .phoneFolder: "phone-folder"
            case .macMessages: "mac-messages"
            case .macFolders: "mac-folders"
            }
        }
    }

    @State private var workspace: HerWorkspace
    @State private var path: [Page]
    @State private var root: Root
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
        phoneFolders: PhoneFoldersStore? = nil,
        openListening: @escaping () -> Void = {},
        openVoiceprint: @escaping () -> Void = {},
        senses: HerSenses?,
        perceptionDeletion: ((@escaping () -> Void) -> AnyView)? = nil,
        talk: @escaping (String) -> Void,
        close: @escaping () -> Void,
        removedThisDevice: @escaping () -> Void,
        accountClosed: @escaping (String) -> Void,
        unsentMessages: @escaping () -> Int? = { nil },
        passkeyCeremony: PasskeyCeremony? = nil,
        opening: HerOpening? = nil,
        work: HerWork? = nil,
        projectLinks: ProjectLinks? = nil,
        doing: HerNow? = nil,
        messageOpener: DeveloperMessageOpener? = nil
    ) {
        self.init(
            workspace: HerWorkspace(api: api, confirmKey: confirmKey, passkeyCeremony: passkeyCeremony),
            doors: HerDoors(
                actions: actions,
                phoneFolders: phoneFolders,
                listening: listening,
                openListening: openListening,
                openVoiceprint: openVoiceprint,
                senses: senses,
                talk: talk,
                openChat: close,
                removedThisDevice: removedThisDevice,
                accountClosed: accountClosed,
                unsentMessages: unsentMessages,
                opening: opening,
                work: work,
                projectLinks: projectLinks,
                messageOpener: messageOpener
            ),
            perceptionDeletion: perceptionDeletion,
            doing: doing ?? .quiet,
            close: close
        )
    }

    init(
        workspace: HerWorkspace,
        doors: HerDoors,
        perceptionDeletion: ((@escaping () -> Void) -> AnyView)? = nil,
        doing: HerNow = .quiet,
        root: Root = .himawari,
        path: [Page] = [],
        close: @escaping () -> Void = {}
    ) {
        _workspace = State(initialValue: workspace)
        _path = State(initialValue: doors.opening?.pages ?? path)
        _root = State(initialValue: doors.opening?.root ?? root)
        self.doors = doors
        self.perceptionDeletion = perceptionDeletion
        self.doing = doing
        self.close = close
    }

    public var body: some View {
        MainWork.shared.note("her-view")
        return NavigationStack(path: $path) {
            StableContent(key: rootKey) { rootPage }
            .refreshable { await load() }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.done, action: close)
                }
            }
            .measuresScrollHitches(root.screen)
            .pausesAvatarWhileScrolling()
            .navigationDestination(for: Page.self) { page in
                StableContent(key: pageKey(page)) {
                    HerDestination(page: page, workspace: workspace, doors: pageDoors, path: $path)
                }
            }
        }
        .task(id: root) { await load() }
        .rereadsOnReturn { await workspace.rereadSettings() }
        .sheet(isPresented: $deletionOpen) {
            perceptionDeletion?({ deletionOpen = false })
        }
        .onChange(of: doors.opening) { _, asked in
            guard let asked else { return }
            root = asked.root
            path = asked.pages
        }
        .onChange(of: path.isEmpty) { _, atRoot in
            if atRoot, root == .himawari { Task { await workspace.recountVault() } }
        }
    }

    struct Surroundings: Equatable, Sendable {
        let listening: ObjectIdentifier?
        let actions: ObjectIdentifier?
        let senses: ObjectIdentifier?
        let hasWork: Bool
        let hasSteps: Bool
        let opensMessages: Bool
        let deletesPerception: Bool
        let opening: HerOpening?
    }

    struct Kept<Shown: Equatable & Sendable>: Equatable, Sendable {
        let shown: Shown
        let surroundings: Surroundings
    }

    private func surroundings(opening: HerOpening?) -> Surroundings {
        Surroundings(
            listening: doors.listening.map { ObjectIdentifier($0) },
            actions: doors.actions.map { ObjectIdentifier($0) },
            senses: doors.senses?.owner,
            hasWork: doors.work != nil,
            hasSteps: doors.projectLinks.steps != nil,
            opensMessages: doors.messageOpener != nil,
            deletesPerception: perceptionDeletion != nil,
            opening: opening
        )
    }

    private var rootKey: Kept<Root> {
        Kept(shown: root, surroundings: surroundings(opening: nil))
    }

    private func pageKey(_ page: Page) -> Kept<Page> {
        Kept(shown: page, surroundings: surroundings(opening: page.readsOpening ? doors.opening : nil))
    }

    @ViewBuilder
    private var rootPage: some View {
        switch root {
        case .himawari: himawari
        case .tasks: HerTasksPage(workspace: workspace, doors: doors) { path.append(.approvals) }
        }
    }

    private var himawari: some View {
        GroupedPage(closeSections: true) {
            Section {
                HerPortrait(mood: doing.mood)
            }
            HerEntryRows(groups: HerEntryGroup.onHerPage, workspace: workspace, doors: doors)
        }
        .navigationTitle(M.herPage)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .modifier(ProbedBar())
        #else
        .toolbar(removing: .title)
        #endif
    }

    private var pageDoors: HerDoors {
        guard perceptionDeletion != nil else { return doors }
        var doors = doors
        doors.openDeletion = { deletionOpen = true }
        return doors
    }

    private func load() async {
        switch root {
        case .himawari:
            await workspace.loadHimawari { await refreshActions() }
        case .tasks:
            async let work: Void = refreshWork()
            async let actions: Void = refreshActions()
            await workspace.loadTasks()
            _ = await (work, actions)
        }
    }

    private func refreshActions() async {
        await doors.actions?.refresh()
    }

    private func refreshWork() async {
        await doors.work?.refresh()
    }
}

#if os(iOS)
struct ProbedBar: ViewModifier {
    func body(content: Content) -> some View {
        switch UserDefaults.standard.string(forKey: "probe.variant") {
        case "plain": content
        case "removing": content.toolbar(removing: .title)
        case "clear":
            content.toolbar { ToolbarItem(placement: .principal) { Text(M.herPage).foregroundStyle(.clear) } }
        case "blank":
            content.toolbar { ToolbarItem(placement: .principal) { Text(verbatim: " ") } }
        default:
            content.toolbar { ToolbarItem(placement: .principal) { Text(verbatim: " ").accessibilityHidden(true) } }
        }
    }
}
#endif
