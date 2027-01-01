import HimawariCore
import HimawariDesign
import SwiftUI

public struct HerSenses {
    let items: [SenseItem]
    let opens: @MainActor (SenseItem) -> Bool
    let state: @MainActor (SenseItem) -> SenseState
    let label: @MainActor (SenseItem, String?) -> AnyView
    let screen: @MainActor (SenseItem, AnyView?, @escaping () -> Void) -> AnyView
    let refresh: @MainActor () async -> Void
    let handover: AnyView?
    let owner: ObjectIdentifier?

    public init(
        items: [SenseItem],
        opens: @escaping @MainActor (SenseItem) -> Bool,
        state: @escaping @MainActor (SenseItem) -> SenseState,
        label: @escaping @MainActor (SenseItem, String?) -> AnyView,
        screen: @escaping @MainActor (SenseItem, AnyView?, @escaping () -> Void) -> AnyView,
        refresh: @escaping @MainActor () async -> Void,
        handover: AnyView? = nil,
        owner: AnyObject? = nil
    ) {
        self.owner = owner.map(ObjectIdentifier.init)
        self.items = items
        self.opens = opens
        self.state = state
        self.label = label
        self.screen = screen
        self.refresh = refresh
        self.handover = handover
    }
}

extension SenseItem {
    var permissionId: String? {
        switch self {
        case .calendar: "calendar"
        case .contacts: "contacts"
        case .photos: "photos"
        default: nil
        }
    }
}

struct HerLinkLabel: View {
    let title: String
    var service: OutsideService? = nil
    var icon: IconName? = nil
    var value: String? = nil

    var body: some View {
        LabeledContent {
            if let value {
                Text(value).foregroundStyle(Color.hmMuted)
            }
        } label: {
            if let icon {
                Label {
                    Text(title).foregroundStyle(Color.hmText)
                } icon: {
                    if let service {
                        ServiceLogo(service, fallback: icon)
                    } else {
                        RowIcon(icon)
                    }
                }
            } else {
                Text(title).foregroundStyle(Color.hmText)
            }
        }
        .contentShape(Rectangle())
    }
}

struct HerEntryLabel: View {
    let entry: HerEntry
    let value: @MainActor () -> String?

    var body: some View {
        HerLinkLabel(title: entry.title, icon: entry.icon, value: value())
    }
}

struct HerActionLabel: View {
    let title: String
    var icon: IconName? = nil
    var value: String? = nil

    var body: some View {
        HerLinkLabel(title: title, icon: icon, value: value)
    }
}

struct PersonalizationPage: View {
    let personal: PersonalStore

    var body: some View {
        GroupedPage(M.personalizationTitle) {
            Section {
                if personal.phase == .loaded {
                    NavigationLink(value: HerPage.Page.name) {
                        HerLinkLabel(title: M.nameRow, value: personal.name ?? M.nameUnset)
                    }
                }
                if personal.canChooseModel, let model = personal.chosenModel {
                    NavigationLink(value: HerPage.Page.model) {
                        HerLinkLabel(title: M.modelRow, value: M.modelName(model))
                    }
                }
            }
            Section {
                NavigationLink(value: HerPage.Page.appearance) {
                    HerLinkLabel(title: M.appearanceTitle, value: M.appearanceName(AppearancePreferences.shared.appearance))
                }
                NavigationLink(value: HerPage.Page.bubbleColor) {
                    HerLinkLabel(title: M.bubbleColorTitle, value: M.bubbleColorValue(AppearancePreferences.shared.preset))
                }
                NavigationLink(value: HerPage.Page.chatText) {
                    HerLinkLabel(title: M.chatTextTitle, value: M.chatTextValue(AppearancePreferences.shared.chatFont, step: AppearancePreferences.shared.chatSizeStep))
                }
                .accessibilityIdentifier("her.chatText")
            }
        }
    }
}

struct VoicePage: View {
    let listening: any HerListening
    let openListening: () -> Void
    let openVoiceprint: () -> Void
    @State private var forgetVoiceprint = false
    @State private var forgetFailed = false

    var body: some View {
        GroupedPage(M.voiceTitle) {
            if let standby = listening.standby {
                Section {
                    ServerSwitch(isOn: standby.isOn) { standby.turn(on: $0) } label: {
                        Text(M.standby).foregroundStyle(Color.hmText)
                    }
                    .accessibilityIdentifier("voice.standby")
                } footer: {
                    Text(M.standbyNote).foregroundStyle(Color.hmMuted)
                }
                Section {
                    ForEach(StandbyScene.allCases, id: \.self) { scene in
                        HerLinkLabel(title: M.standbyScene(scene), value: M.standbyReading(standby.reading(scene)))
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("voice.standby.\(scene.rawValue)")
                    }
                } footer: {
                    Text(M.standbyMeasured).foregroundStyle(Color.hmMuted)
                }
            }
            Section {
                ServerSwitch(isOn: listening.isListening) { on in
                    if on { openListening() } else { listening.stop() }
                } label: {
                    Text(M.listenAlways).foregroundStyle(Color.hmText)
                }
                Button {
                    if listening.hasVoiceprint { forgetVoiceprint = true } else { openVoiceprint() }
                } label: {
                    HerActionLabel(title: M.voiceprint, value: listening.hasVoiceprint ? M.voiceprintKept : listening.voiceprintIsOld ? M.voiceprintOld : M.voiceprintNone)
                }
            }
        }
        .confirmationDialog(M.forgetVoiceprint, isPresented: $forgetVoiceprint, titleVisibility: .visible) {
            Button(M.forgetVoiceprintConfirm, role: .destructive) {
                do { try listening.deleteVoiceprint() } catch { forgetFailed = true }
            }
        } message: {
            Text(M.forgetVoiceprintDetail)
        }
        .alert(M.actionFailed, isPresented: $forgetFailed) {}
    }
}

struct DataAndAppsPage: View {
    let connections: ConnectionsStore
    let chatApps: ChatAppsStore
    let agents: AgentsStore
    let actions: DeviceActionsModel?
    let senses: HerSenses?
    let phoneFolders: PhoneFoldersStore?
    let macSources: MacSourcesStore?

    private enum Local: Hashable {
        case sense(SenseItem)
        case permission(String)
        case files
    }

    var body: some View {
        GroupedPage(M.dataAndAppsTitle) {
            if !local.isEmpty {
                Section {
                    ForEach(local, id: \.self) { entry in
                        row(entry)
                    }
                } header: {
                    Text(M.onThisIPhone).foregroundStyle(Color.hmMuted)
                }
            }
            if let macSources { MacSourcesSection(store: macSources) }
            if connections.phase == .loaded {
                Section {
                    ForEach(connections.joined) { connection in
                        NavigationLink(value: connection.name == GmailStore.source ? HerPage.Page.gmail : HerPage.Page.app(connection.name)) {
                            ConnectionLabel(connection: connection)
                        }
                    }
                    NavigationLink(value: HerPage.Page.addApp) {
                        HerLinkLabel(title: M.connectionAdd, icon: .plus)
                    }
                } header: {
                    Text(M.accountsAndApps).foregroundStyle(Color.hmMuted)
                }
            }
            if !chatApps.apps.isEmpty {
                Section {
                    ForEach(chatApps.apps) { app in
                        NavigationLink(value: HerPage.Page.chatApp(app.name)) {
                            HerLinkLabel(title: app.title, service: .chatApp(app.name), icon: .message, value: app.connected ? M.connectionConnected : M.gmailNotConnected)
                        }
                    }
                } header: {
                    Text(M.chatApps).foregroundStyle(Color.hmMuted)
                } footer: {
                    Text(M.chatAppsNote).foregroundStyle(Color.hmMuted)
                }
            }
            if agents.phase == .loaded, !agents.shown.isEmpty || agents.address != nil {
                Section {
                    ForEach(agents.shown) { agent in
                        NavigationLink(value: HerPage.Page.agent(agent.id)) {
                            HerLinkLabel(title: agent.name, service: agent.clientHost.map(OutsideService.site), icon: .affiliate, value: agent.status == .paused ? M.agentStatus(.paused) : nil)
                        }
                    }
                    if agents.address != nil {
                        NavigationLink(value: HerPage.Page.connectAgent) {
                            HerLinkLabel(title: M.agentConnect, icon: agents.shown.isEmpty ? .affiliate : .plus)
                        }
                    }
                } header: {
                    Text(M.otherAgents).foregroundStyle(Color.hmMuted)
                } footer: {
                    if agents.address != nil {
                        Text(M.agentConnectNote).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .refreshable { await reload() }
        .task { await reload() }
    }

    @ViewBuilder
    private func row(_ entry: Local) -> some View {
        switch entry {
        case .files:
            if let phoneFolders {
                NavigationLink(value: HerPage.Page.phoneFolders) {
                    HerLinkLabel(title: M.phoneFilesTitle, icon: .folder, value: phoneFolders.chosen.map { $0.on ? M.phoneFolderCount($0.folders.count) : M.phoneFilesValueOff })
                }
            }
        case .sense(let item):
            if let senses {
                if senses.opens(item) {
                    NavigationLink(value: HerPage.Page.sense(item)) { senses.label(item, access(item)) }
                } else {
                    senses.label(item, access(item))
                }
            }
        case .permission(let id):
            if let permission = permissions.first(where: { $0.id == id }) {
                NavigationLink(value: HerPage.Page.permission(id)) {
                    HerLinkLabel(title: permission.name, icon: Self.icon(id), value: access(permission, sense: nil) ?? actions?.accessState(permission)?.label)
                }
            }
        }
    }

    private func access(_ item: SenseItem) -> String? {
        let state = senses?.state(item)
        guard state == .on || state == .off else { return nil }
        let id = item.permissionId
        guard let permission = permissions.first(where: { $0.id == id }) else {
            let abilities = id.flatMap { actions?.abilities(under: $0) } ?? []
            let usable = abilities.isEmpty || abilities.contains { $0.choice != .never }
            return state == .on && usable ? M.accessReads : nil
        }
        return access(permission, sense: state)
    }

    private func access(_ permission: PermissionState, sense: SenseState?) -> String? {
        guard let actions else { return sense == .on ? M.accessReads : nil }
        return M.access(.onDevice(
            sense: sense,
            permission: permission.status,
            allowedActions: actions.abilities(under: permission.id).filter { $0.choice != .never }.map(\.action),
            readOnlyActions: actions.readOnlyActions
        ))
    }

    private var permissions: [PermissionState] { actions?.permissions ?? [] }

    private var local: [Local] {
        let order: [Local] = [
            .sense(.calendar), .permission("reminders"), .sense(.contacts), .sense(.health),
            .sense(.location), .sense(.photos), .files, .permission("home"), .sense(.clipboard),
        ]
        return order.compactMap { entry -> Local? in
            switch entry {
            case .files: return phoneFolders == nil ? nil : entry
            case .sense(let item):
                if let senses { return senses.items.contains(item) ? entry : nil }
                guard let fallback = item.permissionId, permissions.contains(where: { $0.id == fallback }) else { return nil }
                return .permission(fallback)
            case .permission(let id):
                return permissions.contains { $0.id == id } ? entry : nil
            }
        }
    }

    private func reload() async {
        async let listed: Void = connections.load()
        async let chatAppsListed: Void = chatApps.load()
        async let agentsListed: Void = agents.load()
        async let macListed: Void? = macSources?.load()
        await phoneFolders?.load()
        await actions?.refresh()
        await senses?.refresh()
        _ = await (listed, chatAppsListed, agentsListed, macListed)
    }

    private static func icon(_ id: String) -> IconName {
        switch id {
        case "calendar": .calendar
        case "reminders": .listCheck
        case "home": .homeBolt
        default: .addressBook
        }
    }
}

private struct ConnectionLabel: View {
    let connection: AppConnection

    var body: some View {
        LabeledContent {
            Text(value).foregroundStyle(Color.hmMuted)
        } label: {
            Label {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    Text(connection.title).foregroundStyle(Color.hmText)
                    if let account = connection.account {
                        Text(account).font(.footnote).foregroundStyle(Color.hmMuted)
                    }
                }
            } icon: {
                ConnectionLogo(app: connection)
            }
        }
        .contentShape(Rectangle())
    }

    private var value: String {
        switch connection.status {
        case "connected": connection.access.flatMap(M.access) ?? M.connectionConnected
        case "needs_reconnect": M.connectionExpired
        default: M.gmailNotConnected
        }
    }
}

struct YourDataPage: View {
    let trash: ChatTrashStore
    let openDeletion: (() -> Void)?

    var body: some View {
        GroupedPage(M.yourDataTitle) {
            SettingsGroup(label: M.takeAndBring) {
                NavigationLink(value: HerPage.Page.exportData) {
                    HerLinkLabel(title: M.exportAction)
                }
                NavigationLink(value: HerPage.Page.importData) {
                    HerLinkLabel(title: M.importGroup)
                }
            }
            SettingsGroup(label: M.removeData) {
                NavigationLink(value: HerPage.Page.chatDays) {
                    HerLinkLabel(title: M.deleteChatsTitle)
                }
                if let openDeletion {
                    Button(action: openDeletion) {
                        HerActionLabel(title: M.deleteRecords)
                    }
                    .rowButton()
                }
                NavigationLink(value: HerPage.Page.chatTrash) {
                    HerLinkLabel(title: M.trashTitle, value: trash.deletions.isEmpty ? nil : "\(trash.deletions.count)")
                }
            }
            Section {
                NavigationLink(value: HerPage.Page.deleteAccount) {
                    Text(M.deleteAccount).foregroundStyle(Color.hmDanger)
                }
            }
        }
        .task { await trash.load() }
    }
}
