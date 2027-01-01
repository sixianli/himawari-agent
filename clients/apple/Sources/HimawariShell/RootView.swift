import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariListen
import HimawariListenUI
import HimawariManage
import HimawariPhotos
import HimawariSenses
import HimawariShare
import SwiftUI
#if os(iOS)
import UserNotifications
#endif

public struct HimawariRootView: View {
    @State private var model = AppModel.launched
    @Environment(\.scenePhase) private var scenePhase

    public init() {}

    public var body: some View {
        Group {
            #if DEBUG && os(iOS)
            if let turns = SendBench.requestedTurns {
                SendBenchView(turns: turns)
            } else if let target = ScrollBench.requested, let label = ScrollBench.requestedLabel {
                ScrollBenchView(target: target, label: label)
            } else if let scene = DemoScene.requested {
                DemoSceneView(scene: scene)
            } else {
                app
            }
            #elseif DEBUG
            if let scene = DemoScene.requested {
                DemoSceneView(scene: scene)
            } else {
                app
            }
            #else
            app
            #endif
        }
        .dismissesKeyboardOnOutsideTap()
        .preferredColorScheme(Self.colorScheme)
        .environment(\.fileViewerMarkdown, { AnyView(FileMarkdownBody(text: $0)) })
    }

    private static var colorScheme: ColorScheme? {
        #if DEBUG
        if DemoScene.requested != nil { return DemoScene.requestedColorScheme }
        #endif
        return AppearancePreferences.shared.appearance.colorScheme
    }

    @State private var handoverEntry: HandoverEntryLink?
    @State private var otpauthImport: VaultOTPAuthImport?
    @State private var launchCovered = true

    private var app: some View {
        Group {
            if model.phase == .active, let chat = model.chat {
                MainShell(model: model, chat: chat)
            } else {
                SignInView(model: model)
            }
        }
        .environment(\.serviceLogos, model.serviceLogos)
        #if os(iOS)
        .overlay {
            if launchCovered {
                LaunchCover(chatReady: model.phase == .active && model.chat != nil) { launchCovered = false }
            }
        }
        #endif
        .onOpenURL { url in
            handoverEntry = HandoverLink.entry(in: url).map(HandoverEntryLink.init)
        }
        .sheet(item: $handoverEntry) { link in
            NavigationStack {
                HandoverEntryRoute(link.entry, safariURL: model.vault.pairingRecord()?.origin)
            }
        }
        .onOpenURL { url in
            if model.phase == .active, let link = VaultOTPAuthImport(url: url) { otpauthImport = link }
        }
        .sheet(item: $otpauthImport) { link in
            VaultOTPAuthImportView(api: model.api, confirmKey: model.confirmKey, link: link) { otpauthImport = nil }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                AppLaunchClock.sceneBecameActive()
                model.becameActive()
            }
            if phase == .background { model.movedToBackground() }
        }
        #if os(iOS)
        .onChange(of: model.badgeCount, initial: true) { _, count in
            guard let count else { return }
            Task { try? await UNUserNotificationCenter.current().setBadgeCount(count) }
        }
        #endif
    }
}

struct HandoverEntryLink: Identifiable {
    let entry: HandoverEntry
    var id: String { entry.rawValue }
}

struct MainShell: View {
    let model: AppModel
    let chat: ChatStore
    private let actionsOverride: DeviceActionsModel?
    private let fixedThreadId: String?
    @State private var lookup: MainThreadLookup
    @State private var lookupAttempt = 0
    @Environment(\.scenePhase) private var scenePhase
    @State private var listening: ListeningController?
    @State private var herSheet: HerSheet?
    @State private var herListenOpen = false
    @State private var herVoiceprintOpen = false
    @State private var passwordAsk: PasswordAsk?
    #if os(iOS)
    @State private var dictation: ChatDictation
    #endif

    init(model: AppModel, chat: ChatStore, actions: DeviceActionsModel? = nil, threadId: String? = nil, herOpen: Bool = false) {
        self.model = model
        self.chat = chat
        actionsOverride = actions
        fixedThreadId = threadId
        _lookup = State(initialValue: MainThreadLookup(locator: MainThreadLocator(api: model.api, confirmKey: model.confirmKey), store: model.deviceStore))
        #if os(iOS)
        _dictation = State(initialValue: ChatDictation(
            makeRoom: { await model.voiceCalls?.listening.stepAsideForCall() },
            giveRoomBack: { await model.voiceCalls?.listening.comeBackAfterCall() }
        ))
        #endif
        _herSheet = State(initialValue: herOpen ? HerSheet(opening: nil) : nil)
    }

    private var actions: DeviceActionsModel? { actionsOverride ?? model.actions }

    var body: some View {
        Group {
            if let threadId = fixedThreadId ?? lookup.threadId {
                #if os(iOS)
                MainChat(model: model, chat: chat, actions: actions, threadId: threadId, covered: herOpen, doors: doors, passwordAsk: $passwordAsk, dictation: dictation)
                    .opensPhoneCalls(phoneDoor, fromLinks: { herSheet = nil })
                #else
                MainChat(model: model, chat: chat, actions: actions, threadId: threadId, covered: herOpen, doors: doors, passwordAsk: $passwordAsk)
                #endif
            } else {
                MainThreadConnecting()
            }
        }
        .task(id: lookupAttempt) {
            guard fixedThreadId == nil else { return }
            await lookup.keepLooking()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { lookupAttempt += 1 }
        }
        .asksForAFirstLook()
        .sheet(item: $herSheet) { sheet in
            StableContent(key: herSheetKey(sheet.opening)) {
                herPage(sheet.opening)
                    .sheetHeights([.large])
                    .presentationDragIndicator(.visible)
            }
        }
        #if os(iOS)
        .hmCover(isPresented: Binding(get: { listening?.recordingKitOpen ?? false }, set: { listening?.recordingKitOpen = $0 })) {
            ListenEvalKitView { listening?.recordingKitOpen = false }
        }
        #endif
        .onAppear {
            guard listening == nil, model.phase == .active else { return }
            #if os(iOS)
            listening = model.voiceCalls?.listening
            #else
            listening = ListeningController(api: model.api)
            #endif
        }
        #if os(iOS)
        .onAppear { NotificationRouter.shared.mainChatOnScreen = !herOpen }
        .onDisappear { NotificationRouter.shared.mainChatOnScreen = false }
        .onChange(of: herOpen) { _, open in NotificationRouter.shared.mainChatOnScreen = !open }
        .onChange(of: chat.revealRequest) { _, request in
            if let request, request.threadId == mainThreadId { herSheet = nil }
        }
        .task(id: PushedPlaceKey(place: NotificationRouter.shared.pushed, mainThreadId: mainThreadId)) { await goWhereThePushPoints() }
        .onChange(of: NotificationRouter.shared.opening, initial: true) { _, asked in
            guard let asked else { return }
            NotificationRouter.shared.opening = nil
            herSheet = HerSheet(opening: asked)
        }
        .agentGrantPrompt(
            api: model.api,
            confirmKey: model.confirmKey,
            requested: NotificationRouter.shared.agentGrantRequested
        ) {
            NotificationRouter.shared.agentGrantRequested = false
        }
        .vaultPrompt(
            api: model.api,
            confirmKey: model.confirmKey,
            actions: actions,
            requested: NotificationRouter.shared.vaultRequested
        ) {
            NotificationRouter.shared.vaultRequested = false
        }
        #endif
    }

    private var mainThreadId: String? { fixedThreadId ?? lookup.threadId }

    #if os(iOS)
    private func goWhereThePushPoints() async {
        guard let place = NotificationRouter.shared.pushed, let mainThreadId else { return }
        let threadId = place.threadId ?? mainThreadId
        if threadId == mainThreadId {
            herSheet = nil
        } else if let projectId = place.projectId {
            openHer(.project(projectId))
        } else {
            NotificationRouter.shared.pushed = nil
            openHer(.tasks)
            return
        }
        await chat.bringUp(place.words, in: threadId)
        if NotificationRouter.shared.pushed == place { NotificationRouter.shared.pushed = nil }
    }
    #endif

    private var doors: MainChatDoors {
        MainChatDoors(
            herPage: {
                herSheet = HerSheet(opening: nil)
            },
            tasks: { openHer(.tasks) },
            approvals: { openHer(.approvals(approvalId: nil)) },
            memoryBatch: { batchIds in openHer(.memoryBatch(batchIds)) },
            models: { openHer(.models) },
            soul: { openHer(.soul) },
            skill: { name in openHer(.skill(name)) },
            owed: { itemIds in openHer(.owed(itemIds)) },
            project: { projectId in openHer(.project(projectId)) },
            projectLine: { place in openHer(.projectLine(place)) }
        )
    }

    private var phoneDoor: PhoneCallDoor {
        .through(model) { listening }
    }

    private func openHer(_ target: HerOpening.Target) {
        herSheet = HerSheet(opening: HerOpening(target))
    }

    private var herOpen: Bool { herSheet != nil }

    private func herSheetKey(_ opening: HerOpening?) -> HerSheetKey {
        HerSheetKey(
            listening: listening.map(ObjectIdentifier.init),
            actions: actions.map(ObjectIdentifier.init),
            senses: model.senses.map(ObjectIdentifier.init),
            passkeys: model.passkeyCeremony != nil,
            opening: opening,
            threadId: fixedThreadId ?? lookup.threadId
        )
    }

    private func projectTalk(_ threadId: String, _ words: ProjectChatWords) -> some View {
        #if os(iOS)
        MainChat(model: model, chat: chat, actions: actions, threadId: threadId, covered: false, doors: doors.insidePage, passwordAsk: $passwordAsk, dictation: dictation)
            .insidePage(words) { herSheet = nil }
        #else
        MainChat(model: model, chat: chat, actions: actions, threadId: threadId, covered: false, doors: doors.insidePage, passwordAsk: $passwordAsk)
            .insidePage(words) { herSheet = nil }
        #endif
    }

    private func herPage(_ opening: HerOpening?) -> some View {
        HerPage(
            api: model.api,
            confirmKey: model.confirmKey,
            listening: listening,
            actions: actions,
            phoneFolders: model.phoneFolders,
            openListening: { herListenOpen = true },
            openVoiceprint: { herVoiceprintOpen = true },
            senses: model.senses.map { HerSenses($0) },
            perceptionDeletion: model.senses.map { senses in
                { (close: @escaping () -> Void) -> AnyView in AnyView(PerceptionDeletionView(model: PerceptionDeletionModel(senses: senses), close: close)) }
            },
            talk: { text in
                herSheet = nil
                chat.drafts.add(text, to: fixedThreadId ?? lookup.threadId)
            },
            close: { herSheet = nil },
            removedThisDevice: {
                herSheet = nil
                model.removedThisDevice()
            },
            accountClosed: { eraseAt in
                herSheet = nil
                model.accountClosed(eraseAt: eraseAt)
            },
            unsentMessages: { model.unsentMessages },
            passkeyCeremony: model.passkeyCeremony,
            opening: opening,
            work: (fixedThreadId ?? lookup.threadId).map { threadId in HerWork.inChat(chat, threadId: threadId) { herSheet = nil } },
            projectLinks: (fixedThreadId ?? lookup.threadId).map { threadId in
                ProjectLinks.inChat(chat, threadId: threadId, page: { AnyView(projectTalk($0, $1)) }) { herSheet = nil }
            },
            doing: HerNow { [chat, lookup, actions, fixedThreadId] in
                chat.herPageMood(in: fixedThreadId ?? lookup.threadId, ownerAwaited: (actions?.waitingCount ?? 0) > 0)
            },
            messageOpener: { [chat] threadId, messageId in
                guard chat.canReveal(messageId: messageId, in: threadId) else { return nil }
                return { chat.reveal(messageId: messageId, in: threadId) }
            }
        )
        .opensPhoneCalls(phoneDoor)
        .environment(\.findsFileInChat) { [chat] file in
            guard let messageId = chat.messageId(showingFile: file.fileId, in: file.threadId) else { return nil }
            return { chat.reveal(messageId: messageId, in: file.threadId) }
        }
        .modifier(ActsOnWork(model: model, actions: actions, passwordAsk: $passwordAsk))
        .environment(\.openBrowserLive) { [chat] opening in
            herSheet = nil
            chat.showBrowser(opening)
        }
        .sheet(isPresented: $herListenOpen) {
            if let listening {
                ListenEntrySheet(controller: listening) { herListenOpen = false }
                    .presentationCornerRadius(DesignTokens.Radius.sheetTop)
            }
        }
        .sheet(isPresented: $herVoiceprintOpen) {
            if let listening {
                VoiceprintEnrollScreen(controller: listening) { herVoiceprintOpen = false }
                    .presentationCornerRadius(DesignTokens.Radius.sheetTop)
            }
        }
    }
}

extension ProjectLinks {
    @MainActor
    static func inChat(
        _ chat: ChatStore,
        threadId: String,
        page: @escaping @MainActor (_ threadId: String, _ words: ProjectChatWords) -> AnyView,
        leave: @escaping () -> Void
    ) -> ProjectLinks {
        ProjectLinks(
            say: { words in
                leave()
                Task { await chat.send(words, in: threadId) }
            },
            steps: { chat.backgroundWork?.subthread($0) == nil ? nil : AnyView(SubthreadPage(store: chat, subthreadId: $0)) },
            chat: page,
            tell: { threadId, words in Task { await chat.send(words, in: threadId) } }
        )
    }
}

struct MainChatDoors {
    let herPage: (() -> Void)?
    let tasks: (() -> Void)?
    let approvals: () -> Void
    let memoryBatch: @MainActor ([String]) -> Void
    let models: @MainActor () -> Void
    let soul: (@MainActor @Sendable () -> Void)?
    let skill: @MainActor @Sendable (String) -> Void
    let owed: @MainActor ([String]) -> Void
    let project: (@MainActor (String) -> Void)?
    let projectLine: (@MainActor (ProjectLinePlace) -> Void)?

    var insidePage: MainChatDoors {
        MainChatDoors(herPage: nil, tasks: nil, approvals: approvals, memoryBatch: memoryBatch, models: models, soul: soul, skill: skill, owed: owed, project: nil, projectLine: nil)
    }
}

extension View {
    func insidePage(_ words: ProjectChatWords, openMain: @escaping @MainActor () -> Void) -> some View {
        environment(\.chatInsidePage, true)
            .environment(\.chatOpensMain, openMain)
            .environment(\.chatPlaceholder, words.placeholder)
            .environment(\.chatEmptyNote, words.emptyNote)
    }
}

struct MainChat: View {
    let model: AppModel
    let chat: ChatStore
    let actions: DeviceActionsModel?
    let threadId: String
    let covered: Bool
    let doors: MainChatDoors
    var sharedProjects: ProjectsStore? = nil
    @Binding var passwordAsk: PasswordAsk?
    #if os(iOS)
    let dictation: ChatDictation
    #endif
    @Environment(\.stillFrames) private var stillFrames
    @State private var files: OwnerFilesStore?
    @State private var doneActions: DoneActionsStore?
    @State private var launchAttachments: [ChatAttachment] = []
    @State private var mailbox: MailboxStore?
    @State private var projects: ProjectsStore?

    var body: some View {
        ChatView(store: chat, threadId: threadId, openHerPage: doors.herPage, openTasks: doors.tasks, openApprovals: doors.approvals, explainSpoken: explainSpoken, fileChanges: files.map { ChatFileChangesLink.make(store: $0, doneActions: doneActions) })
            .task {
                if files == nil { files = OwnerFilesStore(api: model.api, confirmKey: model.confirmKey) }
                if mailbox == nil { mailbox = MailboxStore(api: model.api, confirmKey: model.confirmKey) }
                if doneActions == nil { doneActions = DoneActionsStore(api: model.api, confirmKey: model.confirmKey) }
            }
            .task { if sharedProjects == nil, projects == nil { projects = ProjectsStore(api: model.api, confirmKey: model.confirmKey) } }
            .environment(\.stillFrames, covered || stillFrames)
            .environment(\.chatTryAgain, tryAgain)
            .environment(\.chatPlaceWords, placeWords)
            .environment(\.chatChooseOption, chooseOption)
            .environment(\.chatRoundDeletion, ChatRoundDeletionLink.make(client: ChatDeletionClient(api: model.api, confirmKey: model.confirmKey)))
            .modifier(ChatLaunches(api: model.api, confirmKey: model.confirmKey))
            .environment(\.chatAwaitingOwner, actions?.waitingCount ?? 0)
            .modifier(CountsOwed(model: model, chat: chat, threadId: threadId, covered: covered, hasButton: doors.tasks != nil))
            .modifier(ActsOnWork(model: model, actions: actions, passwordAsk: $passwordAsk))
            .environment(\.chatProjectCard, projectCard)
            .transformEnvironment(\.underMessage) { under in if under == nil { under = underMessage } }
            .transformEnvironment(\.linkMentions) { link in
                if link == nil, let projects = shownProjects, doors.projectLine != nil { link = { projects.linkingMentions($0, $1) } }
            }
            .transformEnvironment(\.openMention) { open in
                if open == nil, let openLine = doors.projectLine {
                    open = { url in
                        guard let place = ProjectLinePlace(url) else { return false }
                        openLine(place)
                        return true
                    }
                }
            }
            .environment(\.heldFileStore, files)
            .environment(\.chatApprovalRuns, actions?.runsToShow ?? [])
            .environment(\.chatBrowserHandBack, browserHandBack)
            .environment(\.chatKeepsSecret, SecretKeeping.form(api: model.api, confirmKey: model.confirmKey, threadId: threadId, actions: actions))
            .environment(\.chatPasswordCardWaiting, actions?.passwordAsk(in: threadId) != nil)
            .environment(\.chatOpensMemoryBatch, doors.memoryBatch)
            #if os(iOS)
            .environment(\.chatDrawsPhotoSheet) { await PhotoLibrary.sheet(of: $0, numberedFrom: $1) }
            #endif
            .modifier(OpensLetters(mailbox: mailbox))
            .environment(\.chatOpensModels, doors.models)
            .environment(\.chatOpensSkill, doors.skill)
            .environment(\.chatOpensOwed, doors.owed)
            .environment(\.chatOpensSoul, doors.soul)
            .environment(\.chatUndoesSoul, undoSoul)
            .environment(\.chatAttachLimits, model.configuration?.attachments)
            .environment(\.chatStartsWithAttachments, launchAttachments)
            .task { launchAttachments = await E2EAttachment.launched() }
            #if os(iOS)
            .environment(\.chatVoice, dictation)
            .environment(\.chatCall, model.voiceCall)
            .environment(\.chatSightPicture) { AnyView(SightPicture(camera: $0)) }
            .modifier(E2EShareSheet())
            #if DEBUG
            .modifier(E2EPhotoSaves(model: model))
            #endif
            #endif
            .modifier(PasswordCardPresentation(model: actions, ask: $passwordAsk))
    }

    private var shownProjects: ProjectsStore? { sharedProjects ?? projects }

    private var browserHandBack: BrowserHandBack? {
        guard let actions else { return nil }
        return { opening in await actions.handBack(opening) }
    }

    private var projectCard: (@MainActor (String) -> AnyView)? {
        guard let projects = shownProjects, let openProject = doors.project else { return nil }
        return { [chat] projectId in
            AnyView(ProjectChatCard(store: projects, projectId: projectId, progress: { chat.backgroundWork?.subthread($0) }, openPage: openProject))
        }
    }

    private var underMessage: (@MainActor (String) -> AnyView)? {
        guard let projects = shownProjects else { return nil }
        return { [chat, threadId] messageId in
            AnyView(ProjectSwapBack(store: projects, messageId: messageId) { words in
                Task { await chat.send(words, in: threadId) }
            })
        }
    }

    private var explainSpoken: (ThreadMessage) -> AnyView {
        let api = model.api
        let confirmKey = model.confirmKey
        return { message in
            AnyView(SpokenExplanationCard(api: api, confirmKey: confirmKey, messageId: message.messageId))
        }
    }

    private var undoSoul: @MainActor @Sendable (SoulNotice) async throws -> Void {
        let undoer = SoulUndoer(api: model.api, confirmKey: model.confirmKey)
        return { [chat, threadId] notice in
            do {
                try await undoer.undo(notice)
            } catch {
                await chat.load(threadId)
                throw error
            }
            await chat.load(threadId)
        }
    }

    private var tryAgain: @Sendable (String, String) async throws -> Void {
        let retrier = ThreadRoundRetrier(api: model.api, confirmKey: model.confirmKey)
        return { threadId, runId in try await retrier.tryAgain(threadId: threadId, runId: runId) }
    }

    private var placeWords: PlaceWords {
        let placer = ThreadWordsPlacer(api: model.api, confirmKey: model.confirmKey)
        return { threadId, messageId, jobRunId in try await placer.place(threadId: threadId, messageId: messageId, jobRunId: jobRunId) }
    }

    private var chooseOption: @MainActor @Sendable (String, ThreadMessage, MessageOptions.Item) async throws -> Void {
        let chooser = ThreadOptionChooser(api: model.api, confirmKey: model.confirmKey)
        return { threadId, message, item in
            guard let options = message.options else { return }
            try await chooser.choose(threadId: threadId, messageId: message.messageId, options: options, item: item)
        }
    }
}

struct MainThreadConnecting: View {
    @PuckSide private var puckSide: CGFloat

    var body: some View {
        VStack(spacing: DesignTokens.Chat.puckBannerGap) {
            GlassAvatar(side: puckSide, mood: .preparing)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: "Himawari"))
            ConnectionCapsule(text: L.text("main.connecting"))
        }
        .padding(.top, DesignTokens.Chat.puckTop)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .himawariScreenBackground()
    }
}

extension ListeningController: HerListening {
    public var standby: (any HerStandby)? {
        #if os(iOS)
        StandbyController.isReady ? microphone : nil
        #else
        nil
        #endif
    }
}

#if os(iOS)
extension StandbyController: HerStandby {
    public var isOn: Bool { switchedOn }
}
#endif
