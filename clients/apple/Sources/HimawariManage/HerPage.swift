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

public enum HerVaultCount: Equatable, Sendable {
    case unsupported
    case unknown
    case items(Int)
}

public struct HerNow: Sendable {
    let mood: @MainActor @Sendable () -> AvatarMood

    public init(mood: @escaping @MainActor @Sendable () -> AvatarMood) {
        self.mood = mood
    }

    static let quiet = HerNow(mood: { .idle })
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
        case phone
        case phoneCalls
        case phoneCall(String)
        case phoneShops
        case phoneLimit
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
        case tasks
        case vault(VaultRoute)
        case permission(String)
        case phoneFolders
        case phoneFolder(String)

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
            case .phone: "phone"
            case .phoneCalls: "phone-calls"
            case .phoneCall: "phone-call"
            case .phoneShops: "phone-shops"
            case .phoneLimit: "phone-limit"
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
            case .tasks: "tasks"
            case .vault: "vault"
            case .permission: "permission"
            case .phoneFolders: "phone-folders"
            case .phoneFolder: "phone-folder"
            }
        }
    }

    @State private var settings: SettingsStore
    @State private var memory: MemoryStore
    @State private var soul: SoulStore
    @State private var skills: SkillsStore
    @State private var quietHours: QuietHoursStore
    @State private var timers: TimersStore
    @State private var mailbox: MailboxStore
    @State private var phone: PhoneStore
    @State private var doneActions: DoneActionsStore
    @State private var owed: OwedStore
    @State private var personal: PersonalStore
    @State private var files: OwnerFilesStore
    @State private var projects: ProjectsStore
    @State private var connections: ConnectionsStore
    @State private var chatApps: ChatAppsStore
    @State private var agents: AgentsStore
    @State private var gmail: GmailStore
    @State private var dataExport: DataExportStore
    @State private var chatTrash: ChatTrashStore
    @State private var accountDeletion: AccountDeletionStore
    @State private var memoryImport: MemoryImportStore
    @State private var serverStatus: ServerStatusStore
    @State private var developer: DeveloperStore
    @State private var passkeys: PasskeyStore?
    @State private var path: [Page]
    @State private var root: Root
    @State private var vaultCount: HerVaultCount = .unknown
    @State private var deletionOpen = false
    private let listening: (any HerListening)?
    private let actions: DeviceActionsModel?
    private let phoneFolders: PhoneFoldersStore?
    private let openListening: () -> Void
    private let openVoiceprint: () -> Void
    private let senses: HerSenses?
    private let perceptionDeletion: ((@escaping () -> Void) -> AnyView)?
    private let talk: (String) -> Void
    private let close: () -> Void
    private let removedThisDevice: () -> Void
    private let accountClosed: (String) -> Void
    private let unsentMessages: () -> Int?
    private let opening: HerOpening?
    private let countVault: () async -> HerVaultCount
    private let vault: ((VaultRoute, VaultNav) -> AnyView)?
    private let work: HerWork?
    private let projectLinks: ProjectLinks
    private let doing: HerNow
    private let messageOpener: DeveloperMessageOpener?
    private let server: String?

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
        self.doing = doing ?? .quiet
        _path = State(initialValue: opening?.pages ?? [])
        _root = State(initialValue: opening?.root ?? .himawari)
        self.opening = opening
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
        server = api.http.currentCredentials?.origin.absoluteString
        _settings = State(initialValue: SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey)))
        _memory = State(initialValue: MemoryStore(gateway: gateway))
        _soul = State(initialValue: SoulStore(gateway: gateway))
        _skills = State(initialValue: SkillsStore(gateway: gateway))
        _quietHours = State(initialValue: QuietHoursStore(gateway: gateway))
        _timers = State(initialValue: TimersStore(gateway: gateway))
        _mailbox = State(initialValue: MailboxStore(gateway: gateway))
        _phone = State(initialValue: PhoneStore(gateway: gateway))
        _doneActions = State(initialValue: DoneActionsStore(gateway: gateway))
        _owed = State(initialValue: OwedStore(gateway: gateway))
        _personal = State(initialValue: PersonalStore(gateway: gateway, loadModels: { try? await api.configuration().chatModels }, refreshModels: { try? await api.models() }, recheckModel: { try? await api.recheckModel($0) }, loadModelJobs: { try? await api.modelJobs() }))
        _files = State(initialValue: OwnerFilesStore(gateway: gateway, api: api))
        _projects = State(initialValue: ProjectsStore(gateway: gateway, api: api))
        _connections = State(initialValue: ConnectionsStore(gateway: gateway))
        _chatApps = State(initialValue: ChatAppsStore(gateway: gateway))
        _agents = State(initialValue: AgentsStore(gateway: gateway))
        _gmail = State(initialValue: GmailStore(gateway: gateway))
        _dataExport = State(initialValue: DataExportStore(gateway: gateway, downloader: DataExportDownloader { try await api.dataExportPart(exportId: $0, offset: $1, length: $2) }))
        _chatTrash = State(initialValue: ChatTrashStore(client: ChatDeletionClient(gateway: gateway)))
        _accountDeletion = State(initialValue: AccountDeletionStore(closer: SignedAccountCloser(http: api.http, confirmKey: confirmKey)))
        _memoryImport = State(initialValue: MemoryImportStore(gateway: gateway))
        _serverStatus = State(initialValue: ServerStatusStore(gateway: gateway))
        _developer = State(initialValue: DeveloperStore(gateway: gateway))
        _passkeys = State(initialValue: passkeyCeremony.map { PasskeyStore(api: api, ceremony: $0) })
        self.listening = listening
        self.actions = actions
        self.phoneFolders = phoneFolders
        self.openListening = openListening
        self.openVoiceprint = openVoiceprint
        self.senses = senses
        self.perceptionDeletion = perceptionDeletion
        self.talk = talk
        self.close = close
        self.removedThisDevice = removedThisDevice
        self.accountClosed = accountClosed
        self.unsentMessages = unsentMessages
        self.work = work
        self.projectLinks = projectLinks ?? ProjectLinks(say: talk)
        self.messageOpener = messageOpener
        countVault = {
            do {
                return .items(try await api.vaultSnapshot().items.count)
            } catch DeviceAPIError.server(let status, _, _) where status == 404 {
                return .unsupported
            } catch {
                return .unknown
            }
        }
        #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
        let vaultModel = VaultAssembly.model(api: api, confirmKey: confirmKey)
        let vaultSettings = SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey))
        let browserSites = BrowserSitesModel(api: api)
        let payments = VaultAssembly.payments(api: api, confirmKey: confirmKey)
        vault = { route, nav in
            AnyView(VaultRouteView(route: route, model: vaultModel, sites: browserSites, settings: vaultSettings, payments: payments, nav: nav, close: nil).task {
                if route == .list {
                    async let sitesRead: Void = browserSites.load()
                    async let paymentsRead: Void = payments.load()
                    await vaultModel.load()
                    _ = await (sitesRead, paymentsRead)
                }
            })
        }
        #else
        vault = nil
        #endif
    }

    init(settings: SettingsStore, memory: MemoryStore, soul: SoulStore? = nil, skills: SkillsStore? = nil, quietHours: QuietHoursStore, timers: TimersStore? = nil, mailbox: MailboxStore? = nil, phone: PhoneStore? = nil, doneActions: DoneActionsStore? = nil, owed: OwedStore? = nil, connections: ConnectionsStore? = nil, chatApps: ChatAppsStore? = nil, agents: AgentsStore? = nil, gmail: GmailStore? = nil, personal: PersonalStore? = nil, files: OwnerFilesStore? = nil, projects: ProjectsStore? = nil, gateway: ManageGateway? = nil, memoryImport: MemoryImportStore? = nil, listening: (any HerListening)? = nil, actions: DeviceActionsModel? = nil, phoneFolders: PhoneFoldersStore? = nil, senses: HerSenses?, perceptionDeletion: AnyView? = nil, vault: AnyView? = nil, vaultItems: HerVaultCount = .items(3), work: HerWork? = nil, doing: HerNow = .quiet, messageOpener: DeveloperMessageOpener? = nil, root: Root = .himawari, accountCloser: any AccountCloser, path: [Page] = [], opening: HerOpening? = nil, close: @escaping () -> Void = {}) {
        _settings = State(initialValue: settings)
        _memory = State(initialValue: memory)
        _soul = State(initialValue: soul ?? SoulStore(shelf: nil))
        _skills = State(initialValue: skills ?? SkillsStore(shelf: nil))
        _quietHours = State(initialValue: quietHours)
        _timers = State(initialValue: timers ?? TimersStore(timers: nil))
        _doneActions = State(initialValue: doneActions ?? DoneActionsStore(snapshot: nil))
        _owed = State(initialValue: owed ?? OwedStore(items: nil))
        let demoGateway = gateway ?? ManageGateway(transport: NoTransport())
        _mailbox = State(initialValue: mailbox ?? MailboxStore(gateway: demoGateway))
        _phone = State(initialValue: phone ?? PhoneStore(gateway: demoGateway))
        _personal = State(initialValue: personal ?? PersonalStore(gateway: demoGateway, loadModels: { nil }))
        _files = State(initialValue: files ?? OwnerFilesStore(files: nil))
        _projects = State(initialValue: projects ?? ProjectsStore(projects: nil))
        _connections = State(initialValue: connections ?? ConnectionsStore(connections: nil))
        _chatApps = State(initialValue: chatApps ?? ChatAppsStore(apps: []))
        _agents = State(initialValue: agents ?? AgentsStore(agents: nil))
        _gmail = State(initialValue: gmail ?? GmailStore(overview: nil))
        _dataExport = State(initialValue: DataExportStore(gateway: demoGateway, downloader: DataExportDownloader { _, _, length in Data(count: length) }))
        _chatTrash = State(initialValue: ChatTrashStore(client: ChatDeletionClient(gateway: demoGateway)))
        _accountDeletion = State(initialValue: AccountDeletionStore(closer: accountCloser))
        _memoryImport = State(initialValue: memoryImport ?? MemoryImportStore(gateway: demoGateway))
        _serverStatus = State(initialValue: ServerStatusStore(gateway: demoGateway))
        _developer = State(initialValue: DeveloperStore(gateway: demoGateway))
        _path = State(initialValue: opening?.pages ?? path)
        _root = State(initialValue: opening?.root ?? root)
        self.opening = opening
        self.listening = listening
        self.actions = actions
        self.phoneFolders = phoneFolders
        openListening = {}
        openVoiceprint = {}
        self.senses = senses
        self.perceptionDeletion = perceptionDeletion.map { shown in { _ in shown } }
        talk = { _ in }
        self.close = close
        removedThisDevice = {}
        accountClosed = { _ in }
        unsentMessages = { 0 }
        self.work = work
        self.doing = doing
        projectLinks = ProjectLinks(say: { _ in })
        self.messageOpener = messageOpener
        let shown = vaultItems
        countVault = { shown }
        server = "https://himawari.example"
        self.vault = vault.map { shown in { _, _ in shown } }
    }

    static func owedDetailPath(_ itemIds: [String]) -> [Page] {
        itemIds.count == 1 ? [.owedThing(itemIds[0])] : []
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
                StableContent(key: pageKey(page)) { destination(page) }
                    .measuresScrollHitches(page.screen)
            }
        }
        .task(id: root) { await load() }
        .rereadsOnReturn { await rereadSettings() }
        .sheet(isPresented: $deletionOpen) {
            perceptionDeletion?({ deletionOpen = false })
        }
        .onChange(of: opening) { _, asked in
            guard let asked else { return }
            root = asked.root
            path = asked.pages
        }
        .onChange(of: path.isEmpty) { _, atRoot in
            if atRoot, root == .himawari { Task { vaultCount = await countVault() } }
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
        let vaultSupported: Bool
        let opening: HerOpening?
    }

    struct Kept<Shown: Equatable & Sendable>: Equatable, Sendable {
        let shown: Shown
        let surroundings: Surroundings
    }

    private func surroundings(vaultSupported: Bool, opening: HerOpening?) -> Surroundings {
        Surroundings(
            listening: listening.map { ObjectIdentifier($0) },
            actions: actions.map { ObjectIdentifier($0) },
            senses: senses?.owner,
            hasWork: work != nil,
            hasSteps: projectLinks.steps != nil,
            opensMessages: messageOpener != nil,
            deletesPerception: perceptionDeletion != nil,
            vaultSupported: vaultSupported,
            opening: opening
        )
    }

    private var rootKey: Kept<Root> {
        Kept(shown: root, surroundings: surroundings(vaultSupported: vaultCount != .unsupported, opening: nil))
    }

    private func pageKey(_ page: Page) -> Kept<Page> {
        let listsVault = page == .settings && vaultCount != .unsupported
        return Kept(shown: page, surroundings: surroundings(vaultSupported: listsVault, opening: page.readsOpening ? opening : nil))
    }

    @ViewBuilder
    private var rootPage: some View {
        switch root {
        case .himawari: himawari
        case .tasks: HerTasksPage(actions: actions, timers: timers, owed: owed, work: work, shown: HerEntry.entries(on: HerEntryGroup.onTasksPage).filter { isAvailable($0) }) { path.append(.approvals) }
        }
    }

    private var himawari: some View {
        GroupedPage(closeSections: true) {
            Section {
                HerPortrait(mood: doing.mood)
            }
            sections(HerEntryGroup.onHerPage)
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
    }

    private func sections(_ groups: [HerEntryGroup]) -> some View {
        ForEach(groups, id: \.self) { group in
            let shown = HerEntry.entries(in: group).filter { isAvailable($0) }
            if !shown.isEmpty {
                Section {
                    ForEach(shown, id: \.self) { entry in
                        row(entry)
                    }
                } header: {
                    if let title = group.title {
                        Text(title).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
    }

    private func row(_ entry: HerEntry) -> some View {
        let page = page(entry)
        return NavigationLink(value: page) {
            HerEntryLabel(entry: entry) { value(entry) }
        }
    }

    private func value(_ entry: HerEntry) -> String? {
        switch entry {
        case .mailbox: mailbox.mailbox?.paused == true ? M.mailboxPaused : nil
        case .phone: phone.phone?.paused == true ? M.phoneOff : nil
        default: nil
        }
    }

    private func page(_ entry: HerEntry) -> Page {
        switch entry {
        case .soul: .soul
        case .memory: .memory
        case .skills: .skills
        case .settings: .settings
        case .files: .files
        case .projects: .projects
        case .tasks: .tasks
        case .doneActions: .doneActions
        case .owed: .owed
        case .timers: .timers
        case .mailbox: .mailbox
        case .phone: .phone
        case .personalization: .personalization
        case .notifications: .notifications
        case .voice: .voice
        case .dataAndApps: .dataAndApps
        case .passwords: .vault(.list)
        case .noMoreAsking: .allowances
        case .yourData: .yourData
        case .devices: .devices
        case .about: .about
        case .developer: .developer
        }
    }

    private func isAvailable(_ entry: HerEntry) -> Bool {
        switch entry {
        case .files: files.available
        case .soul: soul.phase != .unsupported
        case .skills: !skills.skills.isEmpty
        case .projects: !projects.projects.isEmpty
        case .tasks: work != nil
        case .memory, .settings, .personalization, .notifications, .noMoreAsking, .yourData, .devices, .about: true
        case .timers: timers.phase != .unsupported
        case .mailbox: mailbox.mailbox != nil
        case .phone: phone.phone != nil
        case .doneActions: doneActions.phase != .unsupported
        case .owed: owed.everOwed
        case .voice: listening != nil
        case .dataAndApps: connections.phase != .unavailable || agents.phase != .unavailable || actions != nil || senses != nil
        case .passwords: vault != nil && vaultCount != .unsupported
        case .developer: developer.confirmed
        }
    }

    private func addApp(on page: Page, _ starting: NewAppConnection = NewAppConnection()) -> some View {
        AddAppConnectionPage(store: connections, starting: starting, added: { path.replace(page, with: .app($0.name)) }) { path.leave(page) }
    }

    @ViewBuilder
    private func destination(_ page: Page) -> some View {
        switch page {
        case .settings:
            GroupedPage(M.settingsTitle) {
                sections(HerEntryGroup.inSettings)
            }
        case .personalization:
            PersonalizationPage(personal: personal)
        case .voice:
            if let listening {
                VoicePage(listening: listening, openListening: openListening, openVoiceprint: openVoiceprint)
            }
        case .dataAndApps:
            DataAndAppsPage(connections: connections, chatApps: chatApps, agents: agents, actions: actions, senses: senses, phoneFolders: phoneFolders)
        case .phoneFolders:
            if let phoneFolders { PhoneFoldersPage(store: phoneFolders, actions: actions) }
        case .phoneFolder(let id):
            if let phoneFolders {
                PhoneFolderPage(store: phoneFolders, folderId: id) { path.leave(page) }
            }
        case .sense(let item):
            if let senses {
                senses.screen(item, abilities(of: item)) { path.leave(page) }
            }
        case .yourData:
            YourDataPage(trash: chatTrash, openDeletion: perceptionDeletion == nil ? nil : { deletionOpen = true })
        case .soul, .soulVersions, .soulVersion:
            SoulPages(store: soul, page: page) { path.leave(page) }
        case .memory:
            MemoryRootView(store: memory, opening: opening?.memoryOpening)
        case .skills, .skill, .skillText, .skillFile, .skillVersions, .skillVersion, .skillTrial, .skillTrialWork, .skillImport, .skillImportSkill, .skillImportFile, .skillPackage:
            SkillPages(store: skills, page: page, talk: talk, open: { path.append($0) }) { path.leave(page) }
        case .notifications:
            NotificationsPage(store: quietHours) { path.leave(page) }
        case .agent(let id):
            AgentPage(store: agents, agentId: id) { path.leave(page) }
        case .connectAgent:
            if let address = agents.address {
                ConnectAgentPage(address: address)
            }
        case .licenses:
            LicensesPage()
        case .agentMemories(let id):
            AgentMemoriesPage(store: agents, agentId: id)
        case .memoryItem(let id):
            MemoryItemPage(store: memory, memoryId: id) { path.leave(page) }
        case .gmail:
            GmailPage(store: gmail, access: connections.connection(named: GmailStore.source)?.access) { await connections.load() }
                .onDisappear { Task { await connections.load() } }
        case .app(let name):
            AppConnectionPage(store: connections, name: name) { path.leave(page) }
        case .addApp:
            OfferedAppsPage(store: connections, connected: { path.replace(page, with: .app($0)) }, needsClient: { path.append(.appClient($0)) })
        case .addAppByUrl:
            addApp(on: page)
        case .appClient(let request):
            AppClientPage(store: connections, request: request) { path.replace(page, with: .app($0)) }
        case .addSkillApp(let name, let url):
            addApp(on: page, NewAppConnection(serverUrl: url, title: name))
        case .chatApp(let name):
            ChatAppPage(store: chatApps, name: name)
        case .devices:
            HerDevicesPage(store: settings, passkeys: passkeys, unsentMessages: unsentMessages, removedThisDevice: removedThisDevice, highlighted: opening?.highlightedDevice)
        case .device(let id):
            DevicePage(store: settings, deviceId: id, actions: actions, unsentMessages: unsentMessages, removedThisDevice: removedThisDevice) { path.leave(page) }
        case .allowances:
            HerAllowancesPage(memory: memory, waiting: doneActions)
        case .allowance(let id):
            AllowancePage(memory: memory, allowanceId: id) { path.leave(page) }
        case .timers:
            TimersPage(store: timers)
        case .timer(let id):
            TimerDetailPage(store: timers, timerId: id) { path.leave(page) }
        case .mailbox:
            MailboxPage(store: mailbox)
        case .mailboxReceived:
            MailboxListPage(store: mailbox, direction: .received)
        case .mailboxSent:
            MailboxListPage(store: mailbox, direction: .sent)
        case .mailboxSignature:
            MailboxSignaturePage(store: mailbox)
        case .mailboxLetter(let id):
            MailboxLetterPage(store: mailbox, mailId: id)
        case .mailboxOwners:
            MailboxOwnersPage(store: mailbox)
        case .mailboxAccounts:
            MailboxAccountsPage(store: mailbox)
        case .mailboxAccount(let address):
            MailboxAccountPage(store: mailbox, address: address)
        case .phone:
            PhoneHomePage(store: phone)
        case .phoneCalls:
            PhoneCallsPage(store: phone)
        case .phoneCall(let id):
            PhoneCallPage(store: phone, callId: id)
        case .phoneShops:
            PhoneShopsPage(store: phone)
        case .phoneLimit:
            PhoneLimitPage(store: phone) { path.leave(page) }
        case .doneActions:
            DoneActionsPage(store: doneActions, files: files)
        case .doneAction(let id):
            DoneActionPage(store: doneActions, entryId: id)
        case .doneActionBatch(let runId):
            DoneActionBatchPage(store: doneActions, runId: runId)
        case .doneActionFile(let id):
            DoneActionFilePage(store: doneActions, files: files, entryId: id)
        case .owed:
            OwedPage(store: owed)
        case .owedThing(let id):
            OwedThingPage(store: owed, itemId: id, messageOpener: messageOpener)
        case .owedPast:
            OwedPastPage(store: owed)
        case .about:
            AboutPage(server: server, status: serverStatus, handover: senses?.handover)
        case .changelog:
            ChangelogPage()
        case .developer:
            DeveloperPage(
                store: developer,
                showsStatus: true,
                messageOpener: messageOpener,
                push: { path.append(.developerScreen($0)) })
        case .developerScreen(let route):
            DeveloperPage(store: developer, route: route, messageOpener: messageOpener) { path.append(.developerScreen($0)) }
        case .serverStatus:
            ServerStatusPage(store: serverStatus, opensMemoryBackground: true) { path.leave(page) }
        case .memoryBackground:
            MemoryBackgroundPage(store: serverStatus) { path.leave(page) }
        case .memoryTidyUps:
            MemoryTidyUpsPage(store: memory)
        case .exportData:
            DataExportPage(store: dataExport)
        case .chatDays:
            ChatDaysPage(client: chatTrash.client) {
                path.leave(page)
                path.append(.chatTrash)
            }
        case .chatTrash:
            ChatTrashPage(store: chatTrash)
        case .trashedChat(let chat):
            TrashedChatPage(store: chatTrash, chat: chat) { path.leave(page) }
        case .deleteAccount:
            AccountDeletionPage(store: accountDeletion, closed: accountClosed)
        case .importData:
            MemoryImportSourcePage(
                importer: memoryImport,
                openPaste: { path.append(.importPaste) },
                openPreview: { path.append(.importPreview) }
            )
        case .importPaste:
            MemoryImportPastePage(store: memoryImport, openPreview: { path.append(.importPreview) }) { path.leave(page) }
        case .importPreview:
            MemoryImportPreviewPage(store: memoryImport, finish: finishImport) { path.leave(page) }
        case .files:
            FilesPage(store: files)
        case .projects:
            ProjectsPage(store: projects)
        case .project(let projectId):
            ProjectHomePage(store: projects, projectId: projectId, links: projectLinks)
        case .projectLine(let place):
            ProjectMentionedLinePage(store: projects, place: place, links: projectLinks)
        case .tasks:
            work?.rounds()
        case .name:
            NamePage(store: personal) { path.leave(page) }
        case .model:
            ModelPage(store: personal)
        case .refusedModels:
            RefusedModelsPage(store: personal)
        case .refusedModel(let ref):
            RefusedModelPage(store: personal, modelRef: ref)
        case .modelJobs:
            ModelJobsPage(store: personal)
        case .modelJob(let job):
            ModelJobPage(store: personal, job: job)
        case .appearance:
            AppearancePage()
        case .bubbleColor:
            BubbleColorPage()
        case .chatText:
            ChatTextPage()
        case .approvals:
            if let actions {
                ApprovalsView(model: actions, opening: opening, openThread: { _ in close() }) { path.leave(page) }
                    .environment(\.heldFileStore, files)
            }
        case .waitingAgent(let agent):
            if let actions {
                WaitingAgentItemsPage(store: actions.waiting, agent: agent) { path.leave(page) }
            }
        case .handledBatch(let batch):
            if let actions {
                HandledBatchItemsPage(store: actions.waiting, batch: batch) { path.leave(page) }
            }
        case .permission(let id):
            if let actions {
                PermissionAbilitiesPage(model: actions, permissionId: id)
            }
        case .vault(let route):
            vault?(route, VaultNav(
                push: { path.append(.vault($0)) },
                pop: { path.leave(page) },
                backToList: { if path.last == page { path.removeAll { if case .vault(let r) = $0 { r != .list } else { false } } } }))
        }
    }

    private func abilities(of item: SenseItem) -> AnyView? {
        guard let actions, let permissionId = item.permissionId else { return nil }
        if item == .photos { return AnyView(ReadingAbilities(model: actions, permissionId: permissionId)) }
        return AnyView(SenseAbilities(model: actions, permissionId: permissionId))
    }

    private func finishImport() {
        memoryImport.reset()
        path.removeAll { $0 == .importPreview || $0 == .importPaste }
        Task { await memory.load() }
    }

    private func rereadSettings() async {
        async let personalRead: Void = personal.load()
        async let quietRead: Void = quietHours.load()
        async let devicesRead: Void = settings.reread()
        async let connectionsRead: Void = connections.load()
        async let agentsRead: Void = agents.load()
        _ = await (personalRead, quietRead, devicesRead, connectionsRead, agentsRead)
    }

    private func load() async {
        switch root {
        case .himawari: await loadHimawari()
        case .tasks: await loadTasks()
        }
    }

    private func loadTasks() async {
        async let timersLoaded: Void = read("timers") { await timers.load() }
        async let doneActionsLoaded: Void = read("done-actions") { await doneActions.load() }
        async let owedLoaded: Void = read("owed") { await owed.load() }
        async let workLoaded: Void = read("work") { await work?.refresh() }
        await actions?.refresh()
        _ = await (timersLoaded, doneActionsLoaded, owedLoaded, workLoaded)
    }

    private func loadHimawari() async {
        async let filesLoaded: Void = read("files") { await files.load() }
        async let soulLoaded: Void = read("soul") { await soul.load() }
        async let skillsLoaded: Void = read("skills") { await skills.load() }
        async let phoneLoaded: Void = read("phone") { await phone.load() }
        async let projectsLoaded: Void = read("projects") { await projects.load() }
        async let mailboxLoaded: Void = read("mailbox") { await mailbox.load() }
        _ = await (filesLoaded, soulLoaded, skillsLoaded, projectsLoaded, mailboxLoaded, phoneLoaded)
        async let memoryAndActionsLoaded: Void = readMemoryAndActions()
        async let connectedLoaded: Void = readConnected()
        await read("personal") { await personal.load() }
        await read("settings") { await settings.load() }
        await read("quiet-hours") { await quietHours.load() }
        _ = await (memoryAndActionsLoaded, connectedLoaded)
    }

    private func readMemoryAndActions() async {
        await read("memory") { await memory.load() }
        await actions?.refresh()
    }

    private func readConnected() async {
        vaultCount = await countVault()
        await read("connections") { await connections.load() }
        await read("agents") { await agents.load() }
        await read("developer") { await developer.load() }
    }

    private func read(_ name: String, _ load: @MainActor () async -> Void) async {
        await load()
        MainWork.shared.note("read-\(name)")
    }
}
