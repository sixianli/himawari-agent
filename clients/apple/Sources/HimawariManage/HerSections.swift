import HimawariCore
import HimawariDesign
import Observation
import SwiftUI

public enum HerSection: String, CaseIterable, Hashable, Sendable {
    case approvals
    case memory
    case timers
    case personalization
    case notifications
    case passwords
    case noMoreAsking
    case doneActions
    case owed
    case about
    case developer

    var entry: HerEntry? {
        switch self {
        case .approvals: nil
        case .memory: .memory
        case .personalization: .personalization
        case .notifications: .notifications
        case .timers: .timers
        case .passwords: .passwords
        case .noMoreAsking: .noMoreAsking
        case .doneActions: .doneActions
        case .owed: .owed
        case .about: .about
        case .developer: .developer
        }
    }

    public var group: String? { entry?.group.rawValue }

    public var title: String {
        entry?.title ?? L.text("approval.title")
    }

    public var icon: IconName {
        entry?.icon ?? .handStop
    }
}

@MainActor
@Observable
public final class HerWorkspace {
    let settings: SettingsStore
    let memory: MemoryStore
    let skills: SkillsStore
    let connections: ConnectionsStore
    let quietHours: QuietHoursStore
    let timers: TimersStore
    let doneActions: DoneActionsStore
    let owed: OwedStore
    let files: OwnerFilesStore
    let personal: PersonalStore
    let agents: AgentsStore
    let serverStatus: ServerStatusStore
    let developer: DeveloperStore
    public private(set) var vaultCount: HerVaultCount = .unknown
    @ObservationIgnored let api: DeviceAPI
    @ObservationIgnored let confirmKey: DeviceKeySigner
    @ObservationIgnored let server: String?

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        self.api = api
        self.confirmKey = confirmKey
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
        server = api.http.currentCredentials?.origin.absoluteString
        settings = SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey))
        memory = MemoryStore(gateway: gateway)
        skills = SkillsStore(gateway: gateway)
        connections = ConnectionsStore(gateway: gateway)
        quietHours = QuietHoursStore(gateway: gateway)
        timers = TimersStore(gateway: gateway)
        doneActions = DoneActionsStore(gateway: gateway)
        owed = OwedStore(gateway: gateway)
        files = OwnerFilesStore(gateway: gateway, api: api)
        personal = PersonalStore(gateway: gateway, loadModels: { try? await api.configuration().chatModels }, refreshModels: { try? await api.models() }, recheckModel: { try? await api.recheckModel($0) }, loadModelJobs: { try? await api.modelJobs() })
        agents = AgentsStore(gateway: gateway)
        serverStatus = ServerStatusStore(gateway: gateway)
        developer = DeveloperStore(gateway: gateway)
    }

    public func load() async {
        async let settingsLoaded: Void = settings.load()
        async let memoryLoaded: Void = memory.load()
        async let skillsLoaded: Void = skills.load()
        async let quietLoaded: Void = quietHours.load()
        async let timersLoaded: Void = timers.load()
        async let personalLoaded: Void = personal.load()
        async let developerLoaded: Void = developer.load()
        vaultCount = await countVault()
        _ = await (settingsLoaded, memoryLoaded, skillsLoaded, quietLoaded, timersLoaded, personalLoaded, developerLoaded)
    }

    public func rereadSettings() async {
        async let personalRead: Void = personal.load()
        async let quietRead: Void = quietHours.load()
        async let devicesRead: Void = settings.reread()
        _ = await (personalRead, quietRead, devicesRead)
    }

    public func isAvailable(_ section: HerSection, actions: DeviceActionsModel?) -> Bool {
        switch section {
        case .memory, .personalization, .noMoreAsking, .about: true
        case .approvals: actions != nil
        case .notifications: quietHours.hours != nil
        case .timers: timers.phase != .unsupported
        case .doneActions: doneActions.phase != .unsupported
        case .owed: owed.phase != .unsupported
        case .passwords: vaultCount != .unsupported && Self.vaultBuilt
        case .developer: developer.confirmed
        }
    }

    private static var vaultBuilt: Bool {
        #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
        true
        #else
        false
        #endif
    }

    private func countVault() async -> HerVaultCount {
        do {
            return .items(try await api.vaultSnapshot().items.count)
        } catch DeviceAPIError.server(let status, _, _) where status == 404 {
            return .unsupported
        } catch {
            return .unknown
        }
    }
}

extension EnvironmentValues {
    @Entry public var herInSidebar = false
}

public struct HerSectionView: View {
    private let section: HerSection
    private let workspace: HerWorkspace
    private let actions: DeviceActionsModel?
    private let talk: (String) -> Void
    private let openChat: () -> Void
    private let removedThisDevice: () -> Void
    private let unsentMessages: () -> Int?
    private let messageOpener: DeveloperMessageOpener?
    private let memoryOpening: MemoryRootView.Opening?
    @State private var path: [HerPage.Page] = []

    public init(
        section: HerSection,
        workspace: HerWorkspace,
        actions: DeviceActionsModel?,
        talk: @escaping (String) -> Void,
        openChat: @escaping () -> Void,
        removedThisDevice: @escaping () -> Void,
        unsentMessages: @escaping () -> Int? = { nil },
        messageOpener: DeveloperMessageOpener? = nil,
        opensMemoryBatch: [String]? = nil,
        opensModels: Bool = false,
        opensSkill: String? = nil,
        opensOwed: [String]? = nil
    ) {
        let opened: [HerPage.Page] =
            if opensModels { [.model] }
            else if let opensSkill { [.skills, .skill(opensSkill)] }
            else if let opensOwed { HerPage.owedDetailPath(opensOwed) }
            else { [] }
        _path = State(initialValue: opened)
        memoryOpening = opensMemoryBatch.map { .batch($0) }
        self.section = section
        self.workspace = workspace
        self.actions = actions
        self.talk = talk
        self.openChat = openChat
        self.removedThisDevice = removedThisDevice
        self.unsentMessages = unsentMessages
        self.messageOpener = messageOpener
    }

    public var body: some View {
        NavigationStack(path: $path) {
            root
                .navigationDestination(for: HerPage.Page.self) { page in
                    destination(page)
                        .measuresScrollHitches(page.screen)
                }
        }
        .environment(\.herInSidebar, true)
    }

    private var memoryPage: some View {
        MemoryRootView(
            store: workspace.memory,
            opening: memoryOpening,
            rulesShownElsewhere: Set(workspace.quietHours.hours?.rules.map(\.ruleId) ?? []),
            talk: talk
        )
    }

    @ViewBuilder
    private var root: some View {
        switch section {
        case .approvals:
            if let actions {
                ApprovalsView(model: actions, openThread: { _ in openChat() }, close: openChat)
                    .environment(\.heldFileStore, workspace.files)
            }
        case .memory:
            memoryPage
        case .personalization:
            PersonalizationPage(personal: workspace.personal, skills: workspace.skills)
        case .notifications:
            NotificationsPage(store: workspace.quietHours, back: openChat)
        case .timers:
            TimersPage(store: workspace.timers)
        case .passwords:
            #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
            VaultRootView(api: workspace.api, confirmKey: workspace.confirmKey, close: openChat)
            #endif
        case .noMoreAsking:
            HerAllowancesPage(memory: workspace.memory, waiting: workspace.doneActions)
        case .doneActions:
            DoneActionsPage(store: workspace.doneActions, files: workspace.files)
        case .owed:
            OwedPage(store: workspace.owed)
        case .about:
            AboutPage(server: workspace.server, status: workspace.serverStatus)
        case .developer:
            DeveloperPage(
                store: workspace.developer,
                showsStatus: true,
                messageOpener: messageOpener,
                push: { path.append(.developerScreen($0)) })
        }
    }

    @ViewBuilder
    private func destination(_ page: HerPage.Page) -> some View {
        switch page {
        case .name:
            NamePage(store: workspace.personal) { path.leave(page) }
        case .model:
            ModelPage(store: workspace.personal)
        case .refusedModels:
            RefusedModelsPage(store: workspace.personal)
        case .refusedModel(let ref):
            RefusedModelPage(store: workspace.personal, modelRef: ref)
        case .modelJobs:
            ModelJobsPage(store: workspace.personal)
        case .modelJob(let job):
            ModelJobPage(store: workspace.personal, job: job)
        case .appearance:
            AppearancePage()
        case .bubbleColor:
            BubbleColorPage()
        case .chatText:
            ChatTextPage()
        case .memory:
            memoryPage
        case .agent(let id):
            AgentPage(store: workspace.agents, agentId: id) { path.leave(page) }
        case .waitingAgent(let agent):
            if let actions {
                WaitingAgentItemsPage(store: actions.waiting, agent: agent) { path.leave(page) }
            }
        case .handledBatch(let batch):
            if let actions {
                HandledBatchItemsPage(store: actions.waiting, batch: batch) { path.leave(page) }
            }
        case .agentMemories(let id):
            AgentMemoriesPage(store: workspace.agents, agentId: id)
        case .memoryItem(let id):
            MemoryItemPage(store: workspace.memory, memoryId: id) { path.leave(page) }
        case .skills, .skill, .skillText, .skillFile, .skillVersions, .skillVersion, .skillTrial, .skillTrialWork, .skillImport, .skillImportSkill, .skillImportFile, .skillPackage:
            SkillPages(store: workspace.skills, page: page, talk: talk, open: { path.append($0) }) { path.leave(page) }
        case .addSkillApp(let name, let url):
            AddAppConnectionPage(store: workspace.connections, starting: NewAppConnection(serverUrl: url, title: name), added: { path.replace(page, with: .app($0.name)) }) { path.leave(page) }
        case .app(let name):
            AppConnectionPage(store: workspace.connections, name: name) { path.leave(page) }
        case .timers:
            TimersPage(store: workspace.timers)
        case .allowance(let id):
            AllowancePage(memory: workspace.memory, allowanceId: id) { path.leave(page) }
        case .notifications:
            NotificationsPage(store: workspace.quietHours) { path.leave(page) }
        case .timer(let id):
            TimerDetailPage(store: workspace.timers, timerId: id) { path.leave(page) }
        case .doneAction(let id):
            DoneActionPage(store: workspace.doneActions, entryId: id)
        case .doneActionBatch(let runId):
            DoneActionBatchPage(store: workspace.doneActions, runId: runId)
        case .doneActionFile(let id):
            DoneActionFilePage(store: workspace.doneActions, files: workspace.files, entryId: id)
        case .owedThing(let id):
            OwedThingPage(store: workspace.owed, itemId: id, messageOpener: messageOpener)
        case .owedPast:
            OwedPastPage(store: workspace.owed)
        case .device(let id):
            DevicePage(store: workspace.settings, deviceId: id, actions: actions, unsentMessages: unsentMessages, removedThisDevice: removedThisDevice) { path.leave(page) }
        case .serverStatus:
            ServerStatusPage(store: workspace.serverStatus, opensMemoryBackground: true) { path.leave(page) }
        case .memoryBackground:
            MemoryBackgroundPage(store: workspace.serverStatus) { path.leave(page) }
        case .changelog:
            ChangelogPage()
        case .licenses:
            LicensesPage()
        case .developerScreen(let route):
            DeveloperPage(store: workspace.developer, route: route, messageOpener: messageOpener) { path.append(.developerScreen($0)) }
        default:
            EmptyView()
        }
    }
}
