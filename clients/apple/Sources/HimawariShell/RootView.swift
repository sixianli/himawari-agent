import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariListen
import HimawariListenUI
import HimawariManage
import HimawariSenses
import HimawariShare
import SwiftUI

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
    @State private var herOpen: Bool
    @State private var herListenOpen = false
    @State private var herOpensDevices = false
    @State private var herOpensMemoryBatch: [String]?
    @State private var herOpensDataExport = false
    @State private var herOpensModels = false
    @State private var herOpensSkill: String?
    @State private var herOpensDoneActions = false
    @State private var herHighlightsDevice: String?
    @State private var herVoiceprintOpen = false
    #if os(iOS)
    @State private var dictation = ChatDictation()
    #endif

    init(model: AppModel, chat: ChatStore, actions: DeviceActionsModel? = nil, threadId: String? = nil, herOpen: Bool = false) {
        self.model = model
        self.chat = chat
        actionsOverride = actions
        fixedThreadId = threadId
        _lookup = State(initialValue: MainThreadLookup(locator: MainThreadLocator(api: model.api, confirmKey: model.confirmKey), store: model.deviceStore))
        _herOpen = State(initialValue: herOpen)
    }

    private var actions: DeviceActionsModel? { actionsOverride ?? model.actions }

    var body: some View {
        Group {
            if let threadId = fixedThreadId ?? lookup.threadId {
                #if os(iOS)
                MainChat(model: model, chat: chat, actions: actions, threadId: threadId, covered: herOpen, doors: doors, dictation: dictation)
                #else
                MainChat(model: model, chat: chat, actions: actions, threadId: threadId, covered: herOpen, doors: doors)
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
        .overlay(alignment: .bottom) {
            if let listening {
                ListenOverlay(controller: listening)
            }
        }
        .sheet(isPresented: $herOpen) {
            StableContent(key: herSheetKey) { herPage }
                .equatable()
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        #if os(iOS)
        .hmCover(isPresented: Binding(get: { listening?.recordingKitOpen ?? false }, set: { listening?.recordingKitOpen = $0 })) {
            ListenEvalKitView { listening?.recordingKitOpen = false }
        }
        #endif
        .onAppear {
            if listening == nil, model.phase == .active {
                listening = ListeningController(api: model.api, chat: chat)
            }
        }
        #if os(iOS)
        .onAppear { NotificationRouter.shared.mainChatOnScreen = !herOpen }
        .onDisappear { NotificationRouter.shared.mainChatOnScreen = false }
        .onChange(of: herOpen) { _, open in NotificationRouter.shared.mainChatOnScreen = !open }
        .onChange(of: chat.revealRequest) { _, request in
            if request != nil { herOpen = false }
        }
        .onChange(of: NotificationRouter.shared.approvalsRequested, initial: true) { _, requested in
            guard requested else { return }
            NotificationRouter.shared.approvalsRequested = false
            herOpen = true
        }
        .onChange(of: NotificationRouter.shared.devicesRequested, initial: true) { _, requested in
            guard requested else { return }
            NotificationRouter.shared.devicesRequested = false
            herHighlightsDevice = NotificationRouter.shared.signedInDeviceId
            NotificationRouter.shared.signedInDeviceId = nil
            herOpensDevices = true
            herOpen = true
        }
        .onChange(of: NotificationRouter.shared.dataExportRequested, initial: true) { _, requested in
            guard requested else { return }
            NotificationRouter.shared.dataExportRequested = false
            herOpensDataExport = true
            herOpen = true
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
            requested: NotificationRouter.shared.vaultRequested
        ) {
            NotificationRouter.shared.vaultRequested = false
        }
        #endif
    }

    private var doors: MainChatDoors {
        MainChatDoors(
            herPage: { herOpen = true },
            approvals: { herOpen = true },
            memoryBatch: { batchIds in
                herOpensMemoryBatch = batchIds
                herOpen = true
            },
            models: {
                herOpensModels = true
                herOpen = true
            },
            skill: { name in
                herOpensSkill = name
                herOpen = true
            },
            doneActions: {
                herOpensDoneActions = true
                herOpen = true
            }
        )
    }

    private var herSheetKey: HerSheetKey {
        HerSheetKey(
            listening: listening.map(ObjectIdentifier.init),
            actions: actions.map(ObjectIdentifier.init),
            senses: model.senses.map(ObjectIdentifier.init),
            passkeys: model.passkeyCeremony != nil,
            opensDevices: herOpensDevices,
            highlightsDevice: herHighlightsDevice,
            opensMemoryBatch: herOpensMemoryBatch,
            opensDataExport: herOpensDataExport,
            opensModels: herOpensModels,
            opensSkill: herOpensSkill,
            opensDoneActions: herOpensDoneActions,
            threadId: fixedThreadId ?? lookup.threadId
        )
    }

    private var herPage: some View {
        HerPage(
            api: model.api,
            confirmKey: model.confirmKey,
            listening: listening,
            actions: actions,
            openListening: { herListenOpen = true },
            openVoiceprint: { herVoiceprintOpen = true },
            senses: model.senses.map { senses in
                HerSenses(
                    items: senses.items,
                    opens: { senses.opens($0) },
                    label: { AnyView(SenseEntryLabel(model: senses, item: $0)) },
                    screen: { item, back in AnyView(SenseEntryScreen(model: senses, item: item, back: back)) },
                    refresh: { await senses.refresh() },
                    handover: AnyView(SenseHandoverSection { HandoverEntryRows(separated: false) })
                )
            },
            perceptionDeletion: model.senses.map { senses in
                { (close: @escaping () -> Void) -> AnyView in AnyView(PerceptionDeletionView(model: PerceptionDeletionModel(senses: senses), close: close)) }
            },
            talk: { text in
                herOpen = false
                chat.drafts.add(text, to: fixedThreadId ?? lookup.threadId)
            },
            close: { herOpen = false },
            removedThisDevice: {
                herOpen = false
                model.removedThisDevice()
            },
            accountClosed: { eraseAt in
                herOpen = false
                model.accountClosed(eraseAt: eraseAt)
            },
            unsentMessages: { model.unsentMessages },
            passkeyCeremony: model.passkeyCeremony,
            opensDevices: herOpensDevices,
            highlightsDevice: herHighlightsDevice,
            opensMemoryBatch: herOpensMemoryBatch,
            opensDataExport: herOpensDataExport,
            opensModels: herOpensModels,
            opensSkill: herOpensSkill,
            opensDoneActions: herOpensDoneActions,
            tasks: (fixedThreadId ?? lookup.threadId).map { threadId in { AnyView(TasksPage(store: chat, threadId: threadId)) } },
            messageOpener: { [chat] threadId, messageId in
                guard chat.canReveal(messageId: messageId, in: threadId) else { return nil }
                return { chat.reveal(messageId: messageId, in: threadId) }
            }
        )
        .onDisappear {
            herOpensDevices = false
            herHighlightsDevice = nil
            herOpensMemoryBatch = nil
            herOpensDataExport = false
            herOpensModels = false
            herOpensSkill = nil
            herOpensDoneActions = false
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

struct MainChatDoors {
    let herPage: (() -> Void)?
    let approvals: () -> Void
    let memoryBatch: @MainActor ([String]) -> Void
    let models: @MainActor () -> Void
    let skill: @MainActor @Sendable (String) -> Void
    let doneActions: @MainActor () -> Void
}

struct MainChat: View {
    let model: AppModel
    let chat: ChatStore
    let actions: DeviceActionsModel?
    let threadId: String
    let covered: Bool
    let doors: MainChatDoors
    #if os(iOS)
    let dictation: ChatDictation
    #endif
    @Environment(\.stillFrames) private var stillFrames
    @State fileprivate var browserSignIn: PendingApproval?
    @State private var files: OwnerFilesStore?
    @State private var doneActions: DoneActionsStore?
    @State private var launchAttachments: [ChatAttachment] = []

    var body: some View {
        ChatView(store: chat, threadId: threadId, openHerPage: doors.herPage, openApprovals: doors.approvals, explainSpoken: explainSpoken, fileChanges: files.map { ChatFileChangesLink.make(store: $0, doneActions: doneActions) })
            .task {
                if files == nil { files = OwnerFilesStore(api: model.api, confirmKey: model.confirmKey) }
                if doneActions == nil { doneActions = DoneActionsStore(api: model.api, confirmKey: model.confirmKey) }
            }
            .environment(\.stillFrames, covered || stillFrames)
            .environment(\.chatStopRun, stopRun)
            .environment(\.chatTryAgain, tryAgain)
            .environment(\.chatStopBackground, stopBackground)
            .environment(\.chatChooseOption, chooseOption)
            .environment(\.chatRoundDeletion, ChatRoundDeletionLink.make(client: ChatDeletionClient(api: model.api, confirmKey: model.confirmKey)))
            .modifier(ChatLaunches(api: model.api, confirmKey: model.confirmKey))
            .environment(\.chatOwnerAwaited, (actions?.waitingCount ?? 0) > 0)
            .environment(\.chatApprovalCard, approvalCard)
            .environment(\.heldFileStore, files)
            .environment(\.chatApprovalRuns, Set(actions?.pending.map(\.intent.runId) ?? []))
            .environment(\.chatBrowserHandBack, browserHandBack)
            .environment(\.chatKeepsSecret, SecretKeeping.sheet(api: model.api, confirmKey: model.confirmKey))
            .environment(\.chatOpensMemoryBatch, doors.memoryBatch)
            .environment(\.chatOpensModels, doors.models)
            .environment(\.chatOpensSkill, doors.skill)
            .environment(\.chatOpensDoneActions, doors.doneActions)
            .environment(\.chatAttachLimits, model.configuration?.attachments)
            .environment(\.chatStartsWithAttachments, launchAttachments)
            .task { launchAttachments = await E2EAttachment.launched() }
            #if os(iOS)
            .environment(\.chatVoice, dictation)
            .modifier(E2EShareSheet())
            #endif
            .modifier(BrowserSignInPresentation(model: actions, approval: $browserSignIn))
    }

    private var browserHandBack: BrowserHandBack? {
        guard let actions else { return nil }
        return { opening in await actions.handBack(opening) }
    }

    private var approvalCard: (@MainActor (String, @escaping () -> Void, @escaping () -> Void) -> AnyView)? {
        guard let actions else { return nil }
        return { runId, openList, leavePage in
            AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList) { approval in
                leavePage()
                browserSignIn = approval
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

    private var stopRun: @MainActor @Sendable (String, ThreadRunSummary) async throws -> Void {
        let stopper = ThreadRunStopper(api: model.api, confirmKey: model.confirmKey)
        return { threadId, run in try await stopper.stop(threadId: threadId, run: run) }
    }

    private var tryAgain: @Sendable (String, String) async throws -> Void {
        let retrier = ThreadRoundRetrier(api: model.api, confirmKey: model.confirmKey)
        return { threadId, runId in try await retrier.tryAgain(threadId: threadId, runId: runId) }
    }

    private var stopBackground: @MainActor @Sendable (String, String?) async throws -> Void {
        let stopper = BackgroundWorkStopper(api: model.api, confirmKey: model.confirmKey)
        return { threadId, matter in try await stopper.stop(threadId: threadId, matter: matter) }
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

extension ListeningController: HerListening {}
