import HimawariCore
import HimawariDesign
import SwiftUI

public struct HerSenses {
    let items: [SenseItem]
    let opens: @MainActor (SenseItem) -> Bool
    let label: @MainActor (SenseItem) -> AnyView
    let screen: @MainActor (SenseItem, @escaping () -> Void) -> AnyView
    let refresh: @MainActor () async -> Void
    let handover: AnyView?

    public init(
        items: [SenseItem],
        opens: @escaping @MainActor (SenseItem) -> Bool,
        label: @escaping @MainActor (SenseItem) -> AnyView,
        screen: @escaping @MainActor (SenseItem, @escaping () -> Void) -> AnyView,
        refresh: @escaping @MainActor () async -> Void,
        handover: AnyView? = nil
    ) {
        self.items = items
        self.opens = opens
        self.label = label
        self.screen = screen
        self.refresh = refresh
        self.handover = handover
    }
}

struct HerLinkLabel: View {
    let title: String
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
                    RowIcon(icon)
                }
            } else {
                Text(title).foregroundStyle(Color.hmText)
            }
        }
        .contentShape(Rectangle())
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
    let skills: SkillsStore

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
                NavigationLink(value: HerPage.Page.memory) {
                    HerLinkLabel(title: M.memoryTitle)
                }
                if !skills.skills.isEmpty {
                    NavigationLink(value: HerPage.Page.skills) {
                        HerLinkLabel(title: M.skillsTitle, value: "\(skills.skills.count)")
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
            Section {
                ServerSwitch(isOn: listening.isListening) { on in
                    if on { openListening() } else { listening.stop() }
                } label: {
                    Text(M.listenAlways).foregroundStyle(Color.hmText)
                }
                Button {
                    if listening.hasVoiceprint { forgetVoiceprint = true } else { openVoiceprint() }
                } label: {
                    HerActionLabel(title: M.voiceprint, value: listening.hasVoiceprint ? M.voiceprintKept : M.voiceprintNone)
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

    private enum Local: Hashable {
        case sense(SenseItem)
        case permission(String)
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
            if let handover = senses?.handover {
                handover
            }
            if connections.phase == .loaded {
                Section {
                    ForEach(connections.shown) { connection in
                        NavigationLink(value: connection.name == GmailStore.source ? HerPage.Page.gmail : HerPage.Page.app(connection.name)) {
                            HerLinkLabel(title: connection.title, icon: connection.name == GmailStore.source ? .mail : .apps, value: Self.summary(connection))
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
                            HerLinkLabel(title: app.title, icon: .message, value: app.connected ? M.connectionConnected : M.gmailNotConnected)
                        }
                    }
                } header: {
                    Text(M.chatApps).foregroundStyle(Color.hmMuted)
                } footer: {
                    Text(M.chatAppsNote).foregroundStyle(Color.hmMuted)
                }
            }
            if agents.phase == .loaded {
                Section {
                    ForEach(agents.shown) { agent in
                        NavigationLink(value: HerPage.Page.agent(agent.id)) {
                            HerLinkLabel(title: agent.name, icon: .affiliate)
                        }
                    }
                } header: {
                    Text(M.otherAgents).foregroundStyle(Color.hmMuted)
                } footer: {
                    if agents.shown.isEmpty {
                        Text(M.agentsEmpty).foregroundStyle(Color.hmMuted)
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
        case .sense(let item):
            if let senses {
                if senses.opens(item) {
                    NavigationLink(value: HerPage.Page.sense(item)) { senses.label(item) }
                } else {
                    senses.label(item)
                }
            }
        case .permission(let id):
            if let permission = permissions.first(where: { $0.id == id }) {
                NavigationLink(value: HerPage.Page.permission(id)) {
                    HerLinkLabel(title: permission.name, icon: Self.icon(id), value: actions?.accessState(permission)?.label)
                }
            }
        }
    }

    private var permissions: [PermissionState] { actions?.permissions ?? [] }

    private var local: [Local] {
        let order: [Local] = [
            .sense(.calendar), .permission("reminders"), .sense(.contacts), .sense(.health),
            .sense(.location), .sense(.photos), .sense(.clipboard),
        ]
        return order.compactMap { entry -> Local? in
            switch entry {
            case .sense(let item):
                if let senses { return senses.items.contains(item) ? entry : nil }
                let fallback = item == .calendar ? "calendar" : item == .contacts ? "contacts" : nil
                guard let fallback, permissions.contains(where: { $0.id == fallback }) else { return nil }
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
        await actions?.refresh()
        await senses?.refresh()
        _ = await (listed, chatAppsListed, agentsListed)
    }

    private static func icon(_ id: String) -> IconName {
        switch id {
        case "calendar": .calendar
        case "reminders": .listCheck
        default: .addressBook
        }
    }

    static func summary(_ connection: AppConnection) -> String {
        switch connection.status {
        case "connected": connection.account ?? M.connectionConnected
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
            Section {
                NavigationLink(value: HerPage.Page.exportData) {
                    HerLinkLabel(title: M.exportAction)
                }
                NavigationLink(value: HerPage.Page.importData) {
                    HerLinkLabel(title: M.importGroup)
                }
            }
            Section {
                NavigationLink(value: HerPage.Page.chatDays) {
                    HerLinkLabel(title: M.deleteChatsTitle)
                }
                if let openDeletion {
                    Button(action: openDeletion) {
                        HerActionLabel(title: M.deleteRecords)
                    }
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
