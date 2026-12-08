import HimawariCore
import HimawariDesign
import SwiftUI

@MainActor
public protocol HerListening: AnyObject, Sendable {
    var hasVoiceprint: Bool { get }
    var isListening: Bool { get }
    func deleteVoiceprint()
    func stop()
}

public enum HerVaultCount: Equatable, Sendable {
    case unsupported
    case unknown
    case items(Int)
}

public struct HerPage: View {
    enum Page: Hashable {
        case memory
        case rules
        case personalization
        case notificationsHub
        case notifications
        case voice
        case dataAndApps
        case sense(SenseItem)
        case agent(String)
        case gmail
        case app(String)
        case addApp
        case devices
        case device(String)
        case approvals
        case allowances
        case timers
        case timer(String)
        case about
        case name
        case model
        case workSettings
        case workSetting(String)
        case serverStatus
        case developer
        case yourData
        case exportData
        case importData
        case importPaste
        case importPreview
        case files
        case tasks
        case vault(VaultRoute)
        case permission(String)
    }

    @State private var settings: SettingsStore
    @State private var heroScrolledAway = false
    @State private var heroScroll = HeroScroll()
    @State private var memory: MemoryStore
    @State private var quietHours: QuietHoursStore
    @State private var timers: TimersStore
    @State private var personal: PersonalStore
    @State private var workSettings: WorkSettingsStore
    @State private var files: OwnerFilesStore
    @State private var connections: ConnectionsStore
    @State private var agents: AgentsStore
    @State private var gmail: GmailStore
    @State private var dataExport: DataExportStore
    @State private var memoryImport: MemoryImportStore
    @State private var serverStatus: ServerStatusStore
    @State private var developer: DeveloperStore
    @State private var passkeys: PasskeyStore?
    @State private var path: [Page]
    @State private var vaultCount: HerVaultCount = .unknown
    @State private var deletionOpen = false
    private let listening: (any HerListening)?
    private let actions: DeviceActionsModel?
    private let openListening: () -> Void
    private let openVoiceprint: () -> Void
    private let senses: HerSenses?
    private let perceptionDeletion: ((@escaping () -> Void) -> AnyView)?
    private let talk: (String) -> Void
    private let close: () -> Void
    private let removedThisDevice: () -> Void
    private let unsentMessages: () -> Int?
    private var highlightsDevice: String?
    private var memoryOpening: MemoryRootView.Opening?
    private let countVault: () async -> HerVaultCount
    private let vault: ((VaultRoute, VaultNav) -> AnyView)?
    private let tasks: (() -> AnyView)?
    private let server: String?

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
        opensMemoryBatch: String? = nil,
        tasks: (() -> AnyView)? = nil
    ) {
        _path = State(initialValue: opensDevices ? [.devices] : opensMemoryBatch != nil ? [.memory] : [])
        self.highlightsDevice = highlightsDevice
        memoryOpening = opensMemoryBatch.map { .batch($0) }
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
        server = api.http.currentCredentials?.origin.absoluteString
        _settings = State(initialValue: SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey)))
        _memory = State(initialValue: MemoryStore(gateway: gateway))
        _quietHours = State(initialValue: QuietHoursStore(gateway: gateway))
        _timers = State(initialValue: TimersStore(gateway: gateway))
        _personal = State(initialValue: PersonalStore(gateway: gateway, loadModels: { try? await api.configuration().chatModels }))
        _workSettings = State(initialValue: WorkSettingsStore(gateway: gateway))
        _files = State(initialValue: OwnerFilesStore(gateway: gateway, api: api))
        _connections = State(initialValue: ConnectionsStore(gateway: gateway))
        _agents = State(initialValue: AgentsStore(gateway: gateway))
        _gmail = State(initialValue: GmailStore(gateway: gateway))
        _dataExport = State(initialValue: DataExportStore(gateway: gateway, download: { try await api.dataExportArchive(exportId: $0) }))
        _memoryImport = State(initialValue: MemoryImportStore(gateway: gateway))
        _serverStatus = State(initialValue: ServerStatusStore(gateway: gateway))
        _developer = State(initialValue: DeveloperStore(gateway: gateway))
        _passkeys = State(initialValue: passkeyCeremony.map { PasskeyStore(api: api, ceremony: $0) })
        self.listening = listening
        self.actions = actions
        self.openListening = openListening
        self.openVoiceprint = openVoiceprint
        self.senses = senses
        self.perceptionDeletion = perceptionDeletion
        self.talk = talk
        self.close = close
        self.removedThisDevice = removedThisDevice
        self.unsentMessages = unsentMessages
        self.tasks = tasks
        countVault = {
            do {
                return .items(try await api.vaultSnapshot().items.count)
            } catch DeviceAPIError.server(let status, _, _, _) where status == 404 {
                return .unsupported
            } catch {
                return .unknown
            }
        }
        #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
        let vaultModel = VaultAssembly.model(api: api, confirmKey: confirmKey)
        let vaultSettings = SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey))
        vault = { route, nav in AnyView(VaultRouteView(route: route, model: vaultModel, settings: vaultSettings, nav: nav, close: nil).task { if route == .list { await vaultModel.load() } }) }
        #else
        vault = nil
        #endif
    }

    init(settings: SettingsStore, memory: MemoryStore, quietHours: QuietHoursStore, timers: TimersStore? = nil, connections: ConnectionsStore? = nil, agents: AgentsStore? = nil, gmail: GmailStore? = nil, personal: PersonalStore? = nil, files: OwnerFilesStore? = nil, gateway: ManageGateway? = nil, memoryImport: MemoryImportStore? = nil, listening: (any HerListening)? = nil, actions: DeviceActionsModel? = nil, senses: HerSenses? = nil, perceptionDeletion: AnyView? = nil, vault: AnyView? = nil, vaultItems: HerVaultCount = .items(3), path: [Page] = []) {
        _settings = State(initialValue: settings)
        _memory = State(initialValue: memory)
        _quietHours = State(initialValue: quietHours)
        _timers = State(initialValue: timers ?? TimersStore(timers: nil))
        let demoGateway = gateway ?? ManageGateway(transport: NoTransport())
        _personal = State(initialValue: personal ?? PersonalStore(gateway: demoGateway, loadModels: { nil }))
        _workSettings = State(initialValue: WorkSettingsStore(gateway: demoGateway))
        _files = State(initialValue: files ?? OwnerFilesStore(files: nil))
        _connections = State(initialValue: connections ?? ConnectionsStore(connections: nil))
        _agents = State(initialValue: agents ?? AgentsStore(agents: nil))
        _gmail = State(initialValue: gmail ?? GmailStore(overview: nil))
        _dataExport = State(initialValue: DataExportStore(gateway: demoGateway, download: { _ in Data() }))
        _memoryImport = State(initialValue: memoryImport ?? MemoryImportStore(gateway: demoGateway))
        _serverStatus = State(initialValue: ServerStatusStore(gateway: demoGateway))
        _developer = State(initialValue: DeveloperStore(gateway: demoGateway))
        _path = State(initialValue: path)
        self.listening = listening
        self.actions = actions
        openListening = {}
        openVoiceprint = {}
        self.senses = senses
        self.perceptionDeletion = perceptionDeletion.map { shown in { _ in shown } }
        talk = { _ in }
        close = {}
        removedThisDevice = {}
        unsentMessages = { 0 }
        tasks = nil
        let shown = vaultItems
        countVault = { shown }
        server = "https://himawari.example"
        self.vault = vault.map { shown in { _, _ in shown } }
    }

    public var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    HerHero(scroll: heroScroll)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                }
                if let actions, actions.waitingCount > 0 {
                    Section {
                        NavigationLink(value: Page.approvals) {
                            HerLinkLabel(title: M.approvalsWaiting(actions.waitingCount), icon: .hourglass)
                        }
                    }
                }
                ForEach(HerEntryGroup.allCases, id: \.self) { group in
                    let shown = HerEntry.entries(in: group).filter { isAvailable($0) }
                    if !shown.isEmpty {
                        Section {
                            ForEach(shown, id: \.self) { entry in
                                row(entry)
                            }
                        }
                    }
                }
            }
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                HeroScroll.progress(scrolled: geometry.contentOffset.y + geometry.contentInsets.top)
            } action: { _, progress in
                heroScroll.progress = progress
                let away = progress >= 1
                if away != heroScrolledAway { heroScrolledAway = away }
            }
            .refreshable { await load() }
            .herList(M.herPage)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    HerTitle(scroll: heroScroll)
                        .accessibilityHidden(!heroScrolledAway)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.done, action: close)
                }
            }
            .navigationDestination(for: Page.self) { page in
                destination(page)
            }
        }
        .task { await load() }
        .sheet(isPresented: $deletionOpen) {
            perceptionDeletion?({ deletionOpen = false })
        }
        .onChange(of: path.isEmpty) { _, atRoot in
            if atRoot { Task { vaultCount = await countVault() } }
        }
    }

    @ViewBuilder
    private func row(_ entry: HerEntry) -> some View {
        if let page = page(entry) {
            NavigationLink(value: page) {
                HerLinkLabel(title: entry.title, icon: entry.icon)
            }
        }
    }

    private func page(_ entry: HerEntry) -> Page? {
        switch entry {
        case .files: .files
        case .tasks: .tasks
        case .personalization: .personalization
        case .notifications: .notificationsHub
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
        case .files: files.phase != .unsupported
        case .tasks: tasks != nil
        case .personalization, .noMoreAsking, .yourData, .devices, .about: true
        case .notifications: timers.phase != .unsupported || quietHours.hours != nil
        case .voice: listening != nil
        case .dataAndApps: connections.phase == .loaded || agents.phase == .loaded || actions != nil || senses != nil
        case .passwords: vault != nil && vaultCount != .unsupported
        case .developer: developer.confirmed
        }
    }

    @ViewBuilder
    private func destination(_ page: Page) -> some View {
        switch page {
        case .personalization:
            PersonalizationPage(personal: personal)
        case .notificationsHub:
            NotificationsHubPage(timers: timers, quietHours: quietHours)
        case .voice:
            if let listening {
                VoicePage(listening: listening, openListening: openListening, openVoiceprint: openVoiceprint)
            }
        case .dataAndApps:
            DataAndAppsPage(connections: connections, agents: agents, actions: actions, senses: senses)
        case .sense(let item):
            if let senses {
                senses.screen(item) { path.removeLast() }
            }
        case .yourData:
            YourDataPage(openDeletion: perceptionDeletion == nil ? nil : { deletionOpen = true })
        case .memory:
            MemoryRootView(store: memory, opening: memoryOpening, talk: talk)
        case .rules:
            RulesPage(store: memory, quietHours: quietHours.hours, talk: talk)
        case .notifications:
            NotificationsPage(store: quietHours) { path.removeLast() }
        case .agent(let id):
            AgentPage(store: agents, agentId: id) { path.removeLast() }
        case .gmail:
            GmailPage(store: gmail) { path.removeLast() }
                .onDisappear { Task { await connections.load() } }
        case .app(let name):
            AppConnectionPage(store: connections, name: name) { path.removeLast() }
        case .addApp:
            AddAppConnectionPage(store: connections, added: { connection in
                path.removeLast()
                path.append(.app(connection.name))
            }) { path.removeLast() }
        case .devices:
            HerDevicesPage(store: settings, passkeys: passkeys, unsentMessages: unsentMessages, removedThisDevice: removedThisDevice, highlighted: highlightsDevice)
        case .device(let id):
            DevicePage(store: settings, deviceId: id, actions: actions, unsentMessages: unsentMessages, removedThisDevice: removedThisDevice) { path.removeLast() }
        case .allowances:
            HerAllowancesPage(memory: memory) { path.removeLast() }
        case .timers:
            TimersPage(store: timers, open: { path.append(.timer($0)) }) { path.removeLast() }
        case .timer(let id):
            TimerDetailPage(store: timers, timerId: id) { path.removeLast() }
        case .about:
            AboutPage(server: server, status: serverStatus) { path.removeLast() }
        case .developer:
            DeveloperPage(store: developer) { path.append(.serverStatus) }
        case .serverStatus:
            ServerStatusPage(store: serverStatus) { path.removeLast() }
        case .exportData:
            DataTransferPage(export: dataExport, importer: memoryImport, part: .export, openPaste: {}, openPreview: {}) { path.removeLast() }
        case .importData:
            DataTransferPage(
                export: dataExport,
                importer: memoryImport,
                part: .importing,
                openPaste: { path.append(.importPaste) },
                openPreview: { path.append(.importPreview) }
            ) { path.removeLast() }
        case .importPaste:
            MemoryImportPastePage(store: memoryImport, openPreview: { path.append(.importPreview) }) { path.removeLast() }
        case .importPreview:
            MemoryImportPreviewPage(store: memoryImport, finish: finishImport) { path.removeLast() }
        case .files:
            FilesPage(store: files)
        case .tasks:
            tasks?()
        case .name:
            NamePage(store: personal) { path.removeLast() }
        case .model:
            ModelPage(store: personal) { path.removeLast() }
        case .workSettings:
            WorkSettingsPage(store: workSettings)
        case .workSetting(let key):
            WorkSettingPage(store: workSettings, key: key) { path.removeLast() }
        case .approvals:
            if let actions {
                ApprovalsView(model: actions, openThread: { _ in close() }) { path.removeLast() }
            }
        case .permission(let id):
            if let actions {
                PermissionAbilitiesPage(model: actions, permissionId: id)
            }
        case .vault(let route):
            vault?(route, VaultNav(
                push: { path.append(.vault($0)) },
                pop: { path.removeLast() },
                backToList: { path.removeAll { if case .vault(let r) = $0 { r != .list } else { false } } }))
        }
    }

    private func finishImport() {
        memoryImport.reset()
        path.removeAll { $0 == .importPreview || $0 == .importPaste }
        Task { await memory.load() }
    }

    private func load() async {
        async let settingsLoaded: Void = settings.load()
        async let memoryLoaded: Void = memory.load()
        async let quietLoaded: Void = quietHours.load()
        async let timersLoaded: Void = timers.load()
        async let filesLoaded: Void = files.load()
        async let personalLoaded: Void = personal.load()
        async let connectionsLoaded: Void = connections.load()
        async let agentsLoaded: Void = agents.load()
        async let developerLoaded: Void = developer.load()
        await actions?.refreshPermissions()
        vaultCount = await countVault()
        _ = await (settingsLoaded, memoryLoaded, quietLoaded, timersLoaded, personalLoaded, filesLoaded, connectionsLoaded, agentsLoaded, developerLoaded)
    }
}

@MainActor @Observable
final class HeroScroll {
    var progress: CGFloat = 0

    static var distance: CGFloat {
        DesignTokens.Her.heroPaddingTop + DesignTokens.Her.heroAvatar + DesignTokens.Her.heroGap + DesignTokens.Her.heroWordmarkSize
    }

    static func progress(scrolled: CGFloat) -> CGFloat {
        min(1, max(0, scrolled / distance))
    }

    var heroOpacity: CGFloat {
        let start = DesignTokens.Her.heroFadeStart
        return progress <= start ? 1 : max(0, 1 - (progress - start) / (1 - start))
    }

    var titleOpacity: CGFloat {
        let start = DesignTokens.Her.heroFadeStart
        return progress <= start ? 0 : min(1, (progress - start) / (1 - start))
    }

    var heroScale: CGFloat {
        1 - (1 - DesignTokens.Her.titleAvatar / DesignTokens.Her.heroAvatar) * progress
    }

    var titleScale: CGFloat {
        let grown = DesignTokens.Her.heroAvatar / DesignTokens.Her.titleAvatar
        return 1 + (grown - 1) * (1 - titleOpacity) * 0.25
    }
}

struct HerHero: View {
    let scroll: HeroScroll
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: DesignTokens.Her.heroGap) {
            GlassMark(side: DesignTokens.Her.heroAvatar, mark: DesignTokens.Her.heroMark, seeds: Int(DesignTokens.Chat.puckSeeds))
            Wordmark(size: DesignTokens.Her.heroWordmarkSize)
        }
        .scaleEffect(reduceMotion ? 1 : scroll.heroScale, anchor: .top)
        .opacity(scroll.heroOpacity)
        .frame(maxWidth: .infinity)
        .padding(.top, DesignTokens.Her.heroPaddingTop)
        .padding(.bottom, DesignTokens.Her.heroPaddingBottom)
    }
}

struct HerTitle: View {
    let scroll: HeroScroll
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: DesignTokens.Her.heroGap) {
            GlassMark(side: DesignTokens.Her.titleAvatar, mark: DesignTokens.Her.titleMark)
            Wordmark(size: DesignTokens.TypeScale.navTitle.size)
        }
        .scaleEffect(reduceMotion ? 1 : scroll.titleScale)
        .opacity(scroll.titleOpacity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(M.herPage))
        .accessibilityAddTraits(.isHeader)
    }
}

