import HimawariCore
import HimawariDesign
import Observation
import SwiftUI

public enum HerVaultCount: Equatable, Sendable {
    case unsupported
    case unknown
    case items(Int)
}

@MainActor
@Observable
public final class HerWorkspace {
    let settings: SettingsStore
    let memory: MemoryStore
    let soul: SoulStore
    let skills: SkillsStore
    let quietHours: QuietHoursStore
    let timers: TimersStore
    let mailbox: MailboxStore
    let phone: PhoneStore
    let doneActions: DoneActionsStore
    let owed: OwedStore
    let files: OwnerFilesStore
    public let projects: ProjectsStore
    let personal: PersonalStore
    let connections: ConnectionsStore
    let chatApps: ChatAppsStore
    let agents: AgentsStore
    let gmail: GmailStore
    let dataExport: DataExportStore
    let chatTrash: ChatTrashStore
    let accountDeletion: AccountDeletionStore
    let memoryImport: MemoryImportStore
    let serverStatus: ServerStatusStore
    let developer: DeveloperStore
    let passkeys: PasskeyStore?
    let macSources: MacSourcesStore?
    private(set) var vaultCount: HerVaultCount = .unknown
    @ObservationIgnored let server: String?
    @ObservationIgnored let vault: ((VaultRoute, VaultNav) -> AnyView)?
    @ObservationIgnored private let countVault: () async -> HerVaultCount

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner, passkeyCeremony: PasskeyCeremony? = nil) {
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
        server = api.http.currentCredentials?.origin.absoluteString
        settings = SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey))
        memory = MemoryStore(gateway: gateway)
        soul = SoulStore(gateway: gateway)
        skills = SkillsStore(gateway: gateway)
        quietHours = QuietHoursStore(gateway: gateway)
        timers = TimersStore(gateway: gateway)
        mailbox = MailboxStore(gateway: gateway)
        phone = PhoneStore(gateway: gateway)
        doneActions = DoneActionsStore(gateway: gateway)
        owed = OwedStore(gateway: gateway)
        files = OwnerFilesStore(gateway: gateway, api: api)
        projects = ProjectsStore(gateway: gateway, api: api)
        personal = PersonalStore(gateway: gateway, loadModels: { try? await api.configuration().chatModels }, refreshModels: { try? await api.models() }, recheckModel: { try? await api.recheckModel($0) }, loadModelJobs: { try? await api.modelJobs() })
        connections = ConnectionsStore(gateway: gateway)
        chatApps = ChatAppsStore(gateway: gateway)
        agents = AgentsStore(gateway: gateway)
        gmail = GmailStore(gateway: gateway)
        dataExport = DataExportStore(gateway: gateway, downloader: DataExportDownloader { try await api.dataExportPart(exportId: $0, offset: $1, length: $2) })
        chatTrash = ChatTrashStore(client: ChatDeletionClient(gateway: gateway))
        accountDeletion = AccountDeletionStore(closer: SignedAccountCloser(http: api.http, confirmKey: confirmKey))
        memoryImport = MemoryImportStore(gateway: gateway)
        serverStatus = ServerStatusStore(gateway: gateway)
        developer = DeveloperStore(gateway: gateway)
        passkeys = passkeyCeremony.map { PasskeyStore(api: api, ceremony: $0) }
        #if os(iOS)
        macSources = MacSourcesStore(api: api, confirmation: HeldConfirmation(key: confirmKey))
        #else
        macSources = nil
        #endif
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

    init(
        settings: SettingsStore,
        memory: MemoryStore,
        soul: SoulStore? = nil,
        skills: SkillsStore? = nil,
        quietHours: QuietHoursStore,
        gateway: ManageGateway = ManageGateway(transport: NoTransport()),
        timers: TimersStore? = nil,
        mailbox: MailboxStore? = nil,
        phone: PhoneStore? = nil,
        doneActions: DoneActionsStore? = nil,
        owed: OwedStore? = nil,
        connections: ConnectionsStore? = nil,
        chatApps: ChatAppsStore? = nil,
        agents: AgentsStore? = nil,
        gmail: GmailStore? = nil,
        personal: PersonalStore? = nil,
        macSources: MacSourcesStore? = nil,
        files: OwnerFilesStore? = nil,
        projects: ProjectsStore? = nil,
        memoryImport: MemoryImportStore? = nil,
        vault: AnyView? = nil,
        vaultItems: HerVaultCount = .items(3),
        accountCloser: any AccountCloser
    ) {
        self.settings = settings
        self.memory = memory
        self.soul = soul ?? SoulStore(shelf: nil)
        self.skills = skills ?? SkillsStore(shelf: nil)
        self.quietHours = quietHours
        self.timers = timers ?? TimersStore(timers: nil)
        self.mailbox = mailbox ?? MailboxStore(gateway: gateway)
        self.phone = phone ?? PhoneStore(gateway: gateway)
        self.doneActions = doneActions ?? DoneActionsStore(snapshot: nil)
        self.owed = owed ?? OwedStore(items: nil)
        self.connections = connections ?? ConnectionsStore(connections: nil)
        self.chatApps = chatApps ?? ChatAppsStore(apps: [])
        self.agents = agents ?? AgentsStore(agents: nil)
        self.gmail = gmail ?? GmailStore(overview: nil)
        self.personal = personal ?? PersonalStore(gateway: gateway, loadModels: { nil })
        self.files = files ?? OwnerFilesStore(files: nil)
        self.projects = projects ?? ProjectsStore(projects: nil)
        self.memoryImport = memoryImport ?? MemoryImportStore(gateway: gateway)
        dataExport = DataExportStore(gateway: gateway, downloader: DataExportDownloader { _, _, length in Data(count: length) })
        chatTrash = ChatTrashStore(client: ChatDeletionClient(gateway: gateway))
        accountDeletion = AccountDeletionStore(closer: accountCloser)
        serverStatus = ServerStatusStore(gateway: gateway)
        developer = DeveloperStore(gateway: gateway)
        passkeys = nil
        self.macSources = macSources
        server = "https://himawari.example"
        self.vault = vault.map { shown in { _, _ in shown } }
        countVault = { vaultItems }
    }

    public func load() async {
        async let himawari: Void = loadHimawari()
        async let tasks: Void = loadTasks()
        _ = await (himawari, tasks)
    }

    func loadTasks() async {
        async let timersLoaded: Void = read("timers") { await timers.load() }
        async let doneActionsLoaded: Void = read("done-actions") { await doneActions.load() }
        async let owedLoaded: Void = read("owed") { await owed.load() }
        _ = await (timersLoaded, doneActionsLoaded, owedLoaded)
    }

    func loadHimawari(afterMemory: @escaping @MainActor () async -> Void = {}) async {
        async let filesLoaded: Void = read("files") { await files.load() }
        async let soulLoaded: Void = read("soul") { await soul.load() }
        async let skillsLoaded: Void = read("skills") { await skills.load() }
        async let phoneLoaded: Void = read("phone") { await phone.load() }
        async let projectsLoaded: Void = read("projects") { await projects.load() }
        async let mailboxLoaded: Void = read("mailbox") { await mailbox.load() }
        _ = await (filesLoaded, soulLoaded, skillsLoaded, projectsLoaded, mailboxLoaded, phoneLoaded)
        async let memoryLoaded: Void = readMemory(then: afterMemory)
        async let connectedLoaded: Void = readConnected()
        await read("personal") { await personal.load() }
        await read("settings") { await settings.load() }
        await read("quiet-hours") { await quietHours.load() }
        _ = await (memoryLoaded, connectedLoaded)
    }

    private func readMemory(then next: @MainActor () async -> Void) async {
        await read("memory") { await memory.load() }
        await next()
    }

    private func readConnected() async {
        await recountVault()
        await read("connections") { await connections.load() }
        await read("agents") { await agents.load() }
        await read("developer") { await developer.load() }
    }

    private func read(_ name: String, _ load: @MainActor () async -> Void) async {
        await load()
        MainWork.shared.note("read-\(name)")
    }

    public func rereadSettings() async {
        async let personalRead: Void = personal.load()
        async let quietRead: Void = quietHours.load()
        async let devicesRead: Void = settings.reread()
        async let connectionsRead: Void = connections.load()
        async let agentsRead: Void = agents.load()
        _ = await (personalRead, quietRead, devicesRead, connectionsRead, agentsRead)
    }

    func recountVault() async {
        vaultCount = await countVault()
    }

    public var mailboxPausedWords: String? {
        mailbox.mailbox?.paused == true ? M.mailboxPaused : nil
    }

    public var phoneOffWords: String? {
        phone.phone?.paused == true ? M.phoneOff : nil
    }

    public var owedReadyWords: String? {
        owed.ready.isEmpty ? nil : M.owedReadyCount(owed.ready.count)
    }
}

public struct HerDoors {
    let actions: DeviceActionsModel?
    let phoneFolders: PhoneFoldersStore?
    let listening: (any HerListening)?
    let openListening: () -> Void
    let openVoiceprint: () -> Void
    let senses: HerSenses?
    let talk: (String) -> Void
    let openChat: () -> Void
    let removedThisDevice: () -> Void
    let accountClosed: (String) -> Void
    let unsentMessages: () -> Int?
    let opening: HerOpening?
    let work: HerWork?
    let projectLinks: ProjectLinks
    let messageOpener: DeveloperMessageOpener?
    let openApprovals: (() -> Void)?
    var openDeletion: (() -> Void)?

    public init(
        actions: DeviceActionsModel?,
        phoneFolders: PhoneFoldersStore? = nil,
        listening: (any HerListening)? = nil,
        openListening: @escaping () -> Void = {},
        openVoiceprint: @escaping () -> Void = {},
        senses: HerSenses? = nil,
        talk: @escaping (String) -> Void,
        openChat: @escaping () -> Void,
        removedThisDevice: @escaping () -> Void,
        accountClosed: @escaping (String) -> Void,
        unsentMessages: @escaping () -> Int? = { nil },
        opening: HerOpening? = nil,
        work: HerWork? = nil,
        projectLinks: ProjectLinks? = nil,
        messageOpener: DeveloperMessageOpener? = nil,
        openApprovals: (() -> Void)? = nil
    ) {
        self.actions = actions
        self.phoneFolders = phoneFolders
        self.listening = listening
        self.openListening = openListening
        self.openVoiceprint = openVoiceprint
        self.senses = senses
        self.talk = talk
        self.openChat = openChat
        self.removedThisDevice = removedThisDevice
        self.accountClosed = accountClosed
        self.unsentMessages = unsentMessages
        self.opening = opening
        self.work = work
        self.projectLinks = projectLinks ?? ProjectLinks(say: talk)
        self.messageOpener = messageOpener
        self.openApprovals = openApprovals
    }
}

extension HerWorkspace {
    func isAvailable(_ entry: HerEntry, doors: HerDoors) -> Bool {
        switch entry {
        case .files: files.available
        case .soul: soul.phase != .unsupported
        case .skills: !skills.skills.isEmpty
        case .projects: !projects.projects.isEmpty
        case .tasks: doors.work != nil
        case .memory, .settings, .personalization, .notifications, .noMoreAsking, .yourData, .devices, .about: true
        case .timers: timers.phase != .unsupported
        case .mailbox: mailbox.mailbox != nil
        case .phone: phone.phone != nil
        case .doneActions: doneActions.phase != .unsupported
        case .owed: owed.everOwed
        case .voice: doors.listening != nil
        case .dataAndApps: connections.phase != .unavailable || agents.phase != .unavailable || doors.actions != nil || doors.senses != nil
        case .passwords: vault != nil && vaultCount != .unsupported
        case .developer: developer.confirmed
        }
    }
}
