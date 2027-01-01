import HimawariCore
import HimawariDesign
import SwiftUI

struct HerSteps {
    private let held: Binding<[HerPage.Page]>

    init(_ held: Binding<[HerPage.Page]>) {
        self.held = held
    }

    var pages: [HerPage.Page] {
        get { held.wrappedValue }
        nonmutating set { held.wrappedValue = newValue }
    }
}

struct HerDestination: View {
    let page: HerPage.Page
    let workspace: HerWorkspace
    let doors: HerDoors
    private let steps: HerSteps

    init(page: HerPage.Page, workspace: HerWorkspace, doors: HerDoors, path: Binding<[HerPage.Page]>) {
        self.page = page
        self.workspace = workspace
        self.doors = doors
        steps = HerSteps(path)
    }

    private var path: [HerPage.Page] {
        get { steps.pages }
        nonmutating set { steps.pages = newValue }
    }

    var body: some View {
        content
            .measuresScrollHitches(page.screen)
    }

    private func abilities(of item: SenseItem) -> AnyView? {
        guard let actions = doors.actions, let permissionId = item.permissionId else { return nil }
        if item == .photos { return AnyView(ReadingAbilities(model: actions, permissionId: permissionId)) }
        return AnyView(SenseAbilities(model: actions, permissionId: permissionId))
    }

    @ViewBuilder
    private var content: some View {
        switch page {
        case .settings:
            GroupedPage(M.settingsTitle) {
                HerEntryRows(groups: HerEntryGroup.inSettings, workspace: workspace, doors: doors)
            }
        case .personalization:
            PersonalizationPage(personal: workspace.personal)
        case .voice:
            if let listening = doors.listening {
                VoicePage(listening: listening, openListening: doors.openListening, openVoiceprint: doors.openVoiceprint)
            }
        case .dataAndApps:
            DataAndAppsPage(connections: workspace.connections, chatApps: workspace.chatApps, agents: workspace.agents, actions: doors.actions, senses: doors.senses, phoneFolders: doors.phoneFolders, macSources: workspace.macSources)
        case .macMessages:
            if let macSources = workspace.macSources { MacMessagesPage(store: macSources) }
        case .macFolders:
            if let macSources = workspace.macSources { MacFoldersPage(store: macSources) }
        case .phoneFolders:
            if let phoneFolders = doors.phoneFolders {
                PhoneFoldersPage(store: phoneFolders, actions: doors.actions)
            }
        case .phoneFolder(let id):
            if let phoneFolders = doors.phoneFolders {
                PhoneFolderPage(store: phoneFolders, folderId: id) { path.leave(page) }
            }
        case .sense(let item):
            if let senses = doors.senses {
                senses.screen(item, abilities(of: item)) { path.leave(page) }
            }
        case .yourData:
            YourDataPage(trash: workspace.chatTrash, openDeletion: doors.openDeletion)
        case .soul, .soulVersions, .soulVersion:
            SoulPages(store: workspace.soul, page: page) { path.leave(page) }
        case .memory:
            MemoryRootView(store: workspace.memory, opening: doors.opening?.memoryOpening)
        case .skills, .skill, .skillText, .skillFile, .skillVersions, .skillVersion, .skillTrial, .skillTrialWork, .skillImport, .skillImportSkill, .skillImportFile, .skillPackage:
            SkillPages(store: workspace.skills, page: page, talk: doors.talk, open: { path.append($0) }) { path.leave(page) }
        case .notifications:
            NotificationsPage(store: workspace.quietHours) { path.leave(page) }
        case .chatApp(let name):
            ChatAppPage(store: workspace.chatApps, name: name)
        case .agent(let id):
            AgentPage(store: workspace.agents, agentId: id) { path.leave(page) }
        case .connectAgent:
            if let address = workspace.agents.address {
                ConnectAgentPage(address: address)
            }
        case .licenses:
            LicensesPage()
        case .agentMemories(let id):
            AgentMemoriesPage(store: workspace.agents, agentId: id)
        case .memoryItem(let id):
            MemoryItemPage(store: workspace.memory, memoryId: id) { path.leave(page) }
        case .gmail:
            GmailPage(store: workspace.gmail, access: workspace.connections.connection(named: GmailStore.source)?.access) { await workspace.connections.load() }
                .onDisappear { Task { await workspace.connections.load() } }
        case .app(let name):
            AppConnectionPage(store: workspace.connections, name: name) { path.leave(page) }
        case .addApp:
            OfferedAppsPage(store: workspace.connections, connected: { path.replace(page, with: .app($0)) }, needsClient: { path.append(.appClient($0)) })
        case .addAppByUrl:
            addApp()
        case .appClient(let request):
            AppClientPage(store: workspace.connections, request: request) { path.replace(page, with: .app($0)) }
        case .addSkillApp(let name, let url):
            addApp(NewAppConnection(serverUrl: url, title: name))
        case .devices:
            HerDevicesPage(store: workspace.settings, passkeys: workspace.passkeys, unsentMessages: doors.unsentMessages, removedThisDevice: doors.removedThisDevice, highlighted: doors.opening?.highlightedDevice)
        case .device(let id):
            DevicePage(store: workspace.settings, deviceId: id, actions: doors.actions, unsentMessages: doors.unsentMessages, removedThisDevice: doors.removedThisDevice) { path.leave(page) }
        case .allowances:
            HerAllowancesPage(memory: workspace.memory, waiting: workspace.doneActions)
        case .allowance(let id):
            AllowancePage(memory: workspace.memory, allowanceId: id) { path.leave(page) }
        case .ahead:
            HerAheadPage(workspace: workspace)
        case .past(let part):
            HerPastPage(workspace: workspace, doors: doors, part: part)
        case .timer(let id):
            TimerDetailPage(store: workspace.timers, timerId: id) { path.leave(page) }
        case .mailbox:
            MailboxPage(store: workspace.mailbox)
        case .mailboxReceived:
            MailboxListPage(store: workspace.mailbox, direction: .received)
        case .mailboxSent:
            MailboxListPage(store: workspace.mailbox, direction: .sent)
        case .mailboxSignature:
            MailboxSignaturePage(store: workspace.mailbox)
        case .mailboxLetter(let id):
            MailboxLetterPage(store: workspace.mailbox, mailId: id)
        case .mailboxOwners:
            MailboxOwnersPage(store: workspace.mailbox)
        case .mailboxAccounts:
            MailboxAccountsPage(store: workspace.mailbox)
        case .mailboxAccount(let address):
            MailboxAccountPage(store: workspace.mailbox, address: address)
        case .phone:
            PhoneHomePage(store: workspace.phone)
        case .phoneCalls:
            PhoneCallsPage(store: workspace.phone)
        case .phoneCall(let id):
            PhoneCallPage(store: workspace.phone, callId: id)
        case .phoneShops:
            PhoneShopsPage(store: workspace.phone)
        case .phoneLimit:
            PhoneLimitPage(store: workspace.phone) { path.leave(page) }
        case .finishedMatter(let id):
            doors.work?.finished(id)
        case .doneAction(let id):
            DoneActionPage(store: workspace.doneActions, entryId: id)
        case .doneActionBatch(let runId):
            DoneActionBatchPage(store: workspace.doneActions, runId: runId)
        case .doneActionFile(let id):
            DoneActionFilePage(store: workspace.doneActions, files: workspace.files, entryId: id)
        case .owedThing(let id):
            OwedThingPage(store: workspace.owed, itemId: id, messageOpener: doors.messageOpener)
        case .owedPast:
            OwedPastPage(store: workspace.owed)
        case .about:
            AboutPage(server: workspace.server, status: workspace.serverStatus, handover: doors.senses?.handover)
        case .changelog:
            ChangelogPage()
        case .developer:
            DeveloperPage(
                store: workspace.developer,
                showsStatus: true,
                messageOpener: doors.messageOpener,
                push: { path.append(.developerScreen($0)) })
        case .developerScreen(let route):
            DeveloperPage(store: workspace.developer, route: route, messageOpener: doors.messageOpener) { path.append(.developerScreen($0)) }
        case .serverStatus:
            ServerStatusPage(store: workspace.serverStatus, opensMemoryBackground: true) { path.leave(page) }
        case .memoryBackground:
            MemoryBackgroundPage(store: workspace.serverStatus) { path.leave(page) }
        case .memoryTidyUps:
            MemoryTidyUpsPage(store: workspace.memory)
        case .exportData:
            DataExportPage(store: workspace.dataExport)
        case .chatDays:
            ChatDaysPage(client: workspace.chatTrash.client) {
                path.leave(page)
                path.append(.chatTrash)
            }
        case .chatTrash:
            ChatTrashPage(store: workspace.chatTrash)
        case .trashedChat(let chat):
            TrashedChatPage(store: workspace.chatTrash, chat: chat) { path.leave(page) }
        case .deleteAccount:
            AccountDeletionPage(store: workspace.accountDeletion, closed: doors.accountClosed)
        case .importData:
            MemoryImportSourcePage(
                importer: workspace.memoryImport,
                openPaste: { path.append(.importPaste) },
                openPreview: { path.append(.importPreview) }
            )
        case .importPaste:
            MemoryImportPastePage(store: workspace.memoryImport, openPreview: { path.append(.importPreview) }) { path.leave(page) }
        case .importPreview:
            MemoryImportPreviewPage(store: workspace.memoryImport, finish: finishImport) { path.leave(page) }
        case .files:
            FilesPage(store: workspace.files)
        case .projects:
            ProjectsPage(store: workspace.projects)
        case .project(let projectId):
            ProjectHomePage(store: workspace.projects, projectId: projectId, links: doors.projectLinks)
        case .projectLine(let place):
            ProjectMentionedLinePage(store: workspace.projects, place: place, links: doors.projectLinks)
        case .name:
            NamePage(store: workspace.personal) { path.leave(page) }
        case .model:
            ModelPage(store: workspace.personal)
        case .refusedModels:
            RefusedModelsPage(store: workspace.personal)
        case .modelJobs:
            ModelJobsPage(store: workspace.personal)
        case .modelJob(let job):
            ModelJobPage(store: workspace.personal, job: job)
        case .refusedModel(let ref):
            RefusedModelPage(store: workspace.personal, modelRef: ref)
        case .appearance:
            AppearancePage()
        case .bubbleColor:
            BubbleColorPage()
        case .chatText:
            ChatTextPage()
        case .approvals:
            if let actions = doors.actions {
                ApprovalsView(model: actions, opening: doors.opening, openThread: { _ in doors.openChat() }) { path.leave(page) }
                    .environment(\.heldFileStore, workspace.files)
            }
        case .handledApprovals:
            if let actions = doors.actions {
                ApprovalsView(model: actions, startsHandled: true, openThread: { _ in doors.openChat() }) { path.leave(page) }
                    .environment(\.heldFileStore, workspace.files)
            }
        case .waitingAgent(let agent):
            if let actions = doors.actions {
                WaitingAgentItemsPage(store: actions.waiting, agent: agent) { path.leave(page) }
            }
        case .handledBatch(let batch):
            if let actions = doors.actions {
                HandledBatchItemsPage(store: actions.waiting, batch: batch) { path.leave(page) }
            }
        case .permission(let id):
            if let actions = doors.actions {
                PermissionAbilitiesPage(model: actions, permissionId: id)
            }
        case .vault(let route):
            workspace.vault?(route, VaultNav(
                push: { path.append(.vault($0)) },
                pop: { path.leave(page) },
                backToList: { if path.last == page { path.removeAll { if case .vault(let r) = $0 { r != .list } else { false } } } }))
        }
    }

    private func addApp(_ starting: NewAppConnection = NewAppConnection()) -> some View {
        AddAppConnectionPage(store: workspace.connections, starting: starting, added: { path.replace(page, with: .app($0.name)) }) { path.leave(page) }
    }

    private func finishImport() {
        workspace.memoryImport.reset()
        path.removeAll { $0 == .importPreview || $0 == .importPaste }
        Task { await workspace.memory.load() }
    }
}
