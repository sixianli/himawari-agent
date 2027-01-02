import HimawariCore
import HimawariDesign
import SwiftUI
#if os(iOS)
import QuickLook
import UIKit
#endif

public struct ChatView: View {
    private let store: ChatStore
    private let openHerPage: (() -> Void)?
    private let openTasks: (() -> Void)?
    private let openApprovals: (() -> Void)?
    private let threadId: String
    private let draft: ComposerDraft
    @State private var transcriptState = TranscriptState()
    @FocusState private var inputFocused: Bool
    @Environment(\.chatVoice) private var voice
    @Environment(\.chatCall) private var call
    @Environment(\.chatSightPicture) private var sightPicture
    @Environment(\.chatStartsDictating) private var startsDictating
    @Environment(\.chatOpensAttachSheet) private var opensAttachSheet
    @Environment(\.chatReadsPhotoLibrary) private var readsPhotoLibrary
    @Environment(\.chatStartsWithAttachments) private var startsWithAttachments
    @Environment(\.chatOpensSelectText) private var opensSelectText
    @Environment(\.chatShowsCopied) private var showsCopied
    @Environment(\.chatStartsReplyTo) private var startsReplyTo
    @Environment(\.chatAttachLimits) private var attachLimits
    @Environment(\.chatInsidePage) private var insidePage
    @Environment(\.chatPlaceholder) private var pagePlaceholder
    @Environment(\.chatEmptyNote) private var emptyNote
    @Environment(\.chatStopRun) private var stopRun
    @Environment(\.chatRoundDeletion) private var roundDeletion
    @Environment(\.chatStartsPicking) private var startsPicking
    @Environment(\.chatTryAgain) private var startAgain
    @Environment(\.chatPlaceWords) private var placeWords
    @Environment(\.chatChooseOption) private var chooseOption
    @Environment(\.chatLaunchOption) private var launchOption
    @Environment(\.chatAwaitingOwner) private var awaitingOwner
    @Environment(\.chatOwedReady) private var owedReady
    @Environment(\.chatApprovalCard) private var approvalCard
    @Environment(\.chatProjectCard) private var projectCard
    @Environment(\.underMessage) private var underMessage
    @Environment(\.linkMentions) private var linkMentions
    @Environment(\.openMention) private var openMention
    @Environment(\.chatApprovalRuns) private var approvalRuns
    @Environment(\.chatBrowserHandBack) private var browserHandBack
    @Environment(\.chatKeepsSecret) private var keepsSecret
    @Environment(\.chatPasswordCardWaiting) private var passwordCardWaiting
    #if os(macOS)
    @Environment(\.appearsActive) private var looking
    #else
    @Environment(\.scenePhase) private var scenePhase
    private var looking: Bool { scenePhase == .active }
    #endif
    @State private var live: BrowserLiveModel?
    @State private var liveAfter: String?
    @State private var lookingSince: Date = .distantFuture
    @State private var pagesShown: Set<String> = []
    @State private var phone: PhoneBrowser?
    @State private var bottomBarHeight: CGFloat = 0
    @State private var stopping = false
    @State private var stopWanted = false
    @State private var composerHeight: CGFloat = DesignTokens.Size.minTapTarget
    #if os(macOS)
    @Environment(\.chatSide) private var sharedSide
    @State private var ownSide = ChatSide()
    @State private var attaching: AttachOrigin?
    @State private var dropping = false
    #else
    @State private var attachOpen = false
    @State private var shownWhy: ShownWhy?
    @State private var shownSteps: ShownSteps?
    @State private var changing: MessageFile?
    @State private var noting: NotedFiles?
    @State private var shownReceipt: ShownReceipt?
    @State private var keyboardUp = false
    #endif
    @State private var attachProblem: String?
    @State private var attachProblemDetail: String?
    @State private var dictating = false
    @State private var microphoneDenied = false
    @State private var cameraDenied = false
    @State private var sightEnlarged = false
    @State private var dictation = DictationDraft()
    @State private var typingInCall = false
    @State private var toastCount = 0
    @State private var toast: String?
    @State private var keeping: SecretToKeep?
    @State private var askingToDelete: ChatDeletionPick?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(iOS)
    @State private var safari: SafariLink?
    @State private var viewing: FileViewerSession?
    @State private var lift = LiftBoard()
    #endif

    private let explainSpoken: ((ThreadMessage) -> AnyView)?
    private let fileChanges: ChatFileChanges?

    public init(
        store: ChatStore,
        threadId: String,
        openHerPage: (() -> Void)? = nil,
        openTasks: (() -> Void)? = nil,
        openApprovals: (() -> Void)? = nil,
        explainSpoken: ((ThreadMessage) -> AnyView)? = nil,
        fileChanges: ChatFileChanges? = nil
    ) {
        self.store = store
        self.explainSpoken = explainSpoken
        self.fileChanges = fileChanges
        self.openHerPage = openHerPage
        self.openTasks = openTasks
        self.openApprovals = openApprovals ?? openHerPage
        self.threadId = threadId
        draft = store.drafts.draft(in: threadId)
    }

    public var body: some View {
        HoldsWhileCoveringScrolls { measured }
    }

    private var measured: some View {
        MainWork.shared.note("chat-view")
        return MainWork.shared.measure("chat-body") { withFeed }
    }

    private var pageLook: ChatPageLook {
        ChatPageLook(store: ObjectIdentifier(store), threadId: threadId, call: call.map { ObjectIdentifier($0) }, insidePage: insidePage, reduceMotion: reduceMotion)
    }

    private var avatarLook: ChatAvatarLook {
        ChatAvatarLook(page: pageLook, focused: inputFocused, ownerAwaited: awaitingOwner, opens: openHerPage != nil)
    }

    private var stopLook: ChatStopLook {
        ChatStopLook(picture: live.map { ObjectIdentifier($0) }, stopping: stopping, wanted: stopWanted, offered: stopRun != nil)
    }

    private var composerLook: ChatComposerLook {
        ChatComposerLook(
            page: pageLook,
            stop: stopLook,
            voice: voice != nil,
            placeholder: pagePlaceholder,
            limits: attachLimits,
            focused: inputFocused,
            dictating: dictating,
            inCall: inCall,
            typingInCall: typingInCall,
            opensTasks: openTasks != nil,
            waiting: awaitingOwner + owedReady,
            passwordCardWaiting: passwordCardWaiting
        )
    }

    private var pictureLook: ChatPictureLook {
        ChatPictureLook(page: pageLook, stop: stopLook, phone: phone.map { ObjectIdentifier($0) }, bottomInset: bottomBarHeight, approvals: approvals, after: liveAfter)
    }

    private var followUpLook: ChatFollowUpLook {
        ChatFollowUpLook(page: pageLook, stop: stopLook, looking: looking, since: lookingSince)
    }

    private var stage: some View {
        ZStack {
            ChatPagePart(name: "chat-follow-ups", look: followUpLook) { followUps }
            #if os(macOS)
            ChatPagePart(name: "chat-commands", look: ChatMacCommandsLook(avatar: avatarLook, stop: stopLook, attaches: attachLimits != nil)) { macCommands }
            #endif
            layers
            #if os(iOS)
            MessageLiftHost(board: lift)
            #endif
        }
    }

    private func showLive(_ opening: BrowserLiveOpening, keepsTyping: Bool = false) {
        if !keepsTyping { inputFocused = false }
        liveAfter = store.messages(in: threadId).last?.messageId
        let opened = BrowserLiveModel(opening: opening, connect: store.browserLiveConnect, handBack: browserHandBack)
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
            live = opened
            transcriptState.pictureOpen = true
        }
    }

    private func openFromPage(_ opening: BrowserLiveOpening) {
        guard let live, !live.ended, live.opening.runId == opening.runId else {
            showLive(opening)
            return
        }
        Task { await live.takeOver(spot: opening.spot, card: opening.card) }
    }

    @discardableResult
    private func closeLive() -> Task<Void, Never>? {
        guard let closing = live else { return nil }
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
            live = nil
            transcriptState.pictureOpen = false
        }
        return Task { await closing.putAway() }
    }

    private func openOnPhone(_ address: URL, runId: String?) {
        inputFocused = false
        closeLive()
        if let runId { transcriptState.openedOnPhone[runId] = address }
        let opened = PhoneBrowser(address)
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
            phone = opened
            transcriptState.pictureOpen = true
        }
    }

    private func closePhone() {
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.3)) {
            phone = nil
            transcriptState.pictureOpen = false
        }
    }

    private func backToCloud() {
        closePhone()
        guard let runId = store.latestBrowserRun(in: threadId) else { return }
        transcriptState.openedOnPhone[runId] = nil
        showLive(BrowserLiveOpening(threadId: threadId, runId: runId, takeOver: false, waitsForBrowser: true))
    }

    private var givePhonePage: ((PhonePage) -> Void)? {
        guard !store.isPreparing(in: threadId) else { return nil }
        return { page in
            let id = OutgoingMessage.newId()
            guard let shelf = try? ChatFileShelf.applicationSupport(),
                  let file = try? shelf.keep(Data(page.fileText.utf8), named: page.fileName, id: id)
            else { return show(.fileUnreadable) }
            let attachment = ChatAttachment(id: id, name: page.fileName, content: .file(file), originalBytes: file.count)
            let messageId = OutgoingMessage.newId()
            let requestId = OutgoingMessage.newId()
            store.show(L.text("browser.phone.giveWords"), attachments: [attachment], requestId: requestId, in: threadId, messageId: messageId)
            transcriptState.goToLatest()
            Task {
                do {
                    try await store.send(L.text("browser.phone.giveWords"), attachments: [attachment], requestId: requestId, in: threadId, messageId: messageId)
                } catch {
                    if let problem = error as? ChatAttachmentProblem { show(problem) }
                }
            }
        }
    }

    private var pageAskedFor: ProcessStep? {
        guard looking else { return nil }
        return store.pageToShow(in: threadId, since: lookingSince)
    }

    private func showPageAskedFor() {
        guard let step = pageAskedFor, let runId = store.latestBrowserRun(in: threadId), pagesShown.insert(step.id).inserted else { return }
        guard live == nil, phone == nil else { return }
        showLive(BrowserLiveOpening(threadId: threadId, runId: runId, takeOver: false, waitsForBrowser: true), keepsTyping: draft.hasContent)
    }

    private var pictured: ThreadRunSummary? {
        store.watchedRun(store.latestBrowserRun(in: threadId) ?? live?.opening.runId, in: threadId)
    }

    private var liveSaying: String? {
        if let run = pictured ?? store.workingRun(in: threadId), let step = store.steps(ofRun: run.runId).last, step.isUnderWay, !step.title.isEmpty { return step.said }
        guard !store.isAnswering(in: threadId),
              let last = store.messages(in: threadId).last, last.role == .agent, last.messageId != liveAfter,
              let text = store.texts[last.contentRef]
        else { return nil }
        let line = MessageReply.quoteLine(text)
        return line.isEmpty ? nil : line
    }

    private var liveCard: AnyView? {
        guard let approvalCard, let run = pictured ?? store.stoppableRun(in: threadId), approvalRuns.contains(run.runId) else { return nil }
        return approvalCard(run.runId, {}, {})
    }

    private var liveResume: (() -> Void)? {
        guard !store.isPreparing(in: threadId) else { return nil }
        return { deliver(L.text("browser.live.goOnWords"), fromComposer: false) }
    }

    @ViewBuilder
    private var livePage: some View {
        if let live {
            BrowserLiveView(
                model: live,
                standing: store.browserLiveStanding(in: threadId, watching: pictured?.runId),
                saying: liveSaying,
                bottomInset: live.typing ? 0 : bottomBarHeight,
                close: { closeLive() },
                resume: liveResume,
                card: liveCard,
                openOnPhone: { openOnPhone($0, runId: live.opening.runId) }
            )
            .environment(\.openBrowserLive, openFromPage)
            .id(ObjectIdentifier(live))
            .ignoresSafeArea(.container, edges: .bottom)
            .transition(reduceMotion ? .identity : .move(edge: .bottom).combined(with: .opacity))
        }
        if let phone {
            BrowserPhoneView(
                browser: phone,
                bottomInset: DesignTokens.Size.composerBottom,
                close: closePhone,
                backToCloud: backToCloud,
                give: givePhonePage
            )
            .id(ObjectIdentifier(phone))
            .ignoresSafeArea(.container, edges: .bottom)
            .transition(reduceMotion ? .identity : .move(edge: .bottom).combined(with: .opacity))
        }
    }

    private var emptyHint: some View {
        ZStack {
            if store.isEmptyChat(threadId), !inCall, !insidePage {
                EmptyChatMark()
                    .transition(.opacity.animation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.emptyFadeSeconds)))
            }
            if store.isEmptyChat(threadId), let emptyNote {
                Text(emptyNote)
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, Self.edge)
                    .accessibilityIdentifier("chat.empty.note")
            }
        }
    }

    private var layers: some View {
        ZStack {
            ChatTranscript(store: store, threadId: threadId, state: transcriptState, call: call, reconnecting: reconnecting, approvals: approvals, actions: rowActions, doors: doors)
                .equatable()
                .chatTextSetting()
                .accessibilityHidden(showsBrowser)
            if let call {
                VoiceCaptionKeeper(call: call, store: store, threadId: threadId)
            }
            ChatPagePart(name: "chat-empty", look: ChatEmptyLook(page: pageLook, inCall: inCall, note: emptyNote)) { emptyHint }
            #if os(iOS)
            if !insidePage || transcriptState.sightBottom > 0 {
                HeaderFade(state: transcriptState, inCall: inCall, underFlower: !insidePage)
            }
            #endif
            ChatPagePart(name: "chat-picture", look: pictureLook) { livePage }
            if showsBottomBar {
                ComposerFade(covered: transcriptState.picking == nil ? bottomCovered : transcriptState.bottomInset)
                    .ignoresSafeArea(.container, edges: .bottom)
            }
            #if os(iOS)
            sightWindow
            #endif
            chrome
                .ignoresSafeArea(.container, edges: .bottom)
            #if DEBUG
            E2ETimingProbe()
                .allowsHitTesting(false)
            TranscriptBuildsProbe()
                .allowsHitTesting(false)
            #endif
            #if DEBUG && os(iOS)
            LiftTimingProbe()
                .allowsHitTesting(false)
            RowHeightProbe()
                .allowsHitTesting(false)
            SendMotionProbe()
                .allowsHitTesting(false)
            PulledAsideProbe()
                .allowsHitTesting(false)
            #endif
        }
        #if os(iOS)
        .simultaneousGesture(TapGesture().onEnded { if !TapTrail.isPicking { transcriptState.selecting = nil } }, including: transcriptState.selecting == nil ? .subviews : .all)
        #endif
    }

    #if os(iOS)
    @ViewBuilder
    private var sightWindow: some View {
        if let sight = call?.sight, let camera = sight.camera, camera.source == .camera, let sightPicture, inCall {
            let small = keyboardUp || showsBrowser
            CallSightWindow(
                sight: sight,
                size: small ? .mini : sightEnlarged ? .full : .card,
                bar: bottomCovered,
                pills: reconnecting ? transcriptState.pillsHeight + DesignTokens.Chat.puckBannerGap : 0,
                underFlower: !insidePage,
                picture: sightPicture(camera),
                resize: showsBrowser && !keyboardUp ? nil : {
                    if keyboardUp {
                        inputFocused = false
                        typingInCall = false
                    } else {
                        sightEnlarged.toggle()
                    }
                },
                covers: { transcriptState.sightBottom = $0 }
            )
            .id(ObjectIdentifier(camera))
            .transition(.opacity)
            .onChange(of: small, initial: true) { _, small in transcriptState.sightOpen = !small }
            .onDisappear {
                guard sight.camera == nil || sight.camera === camera else { return }
                transcriptState.sightBottom = 0
                transcriptState.sightOpen = false
                sightEnlarged = false
                sight.close()
            }
        }
    }

    private func show(_ notice: CallSight.Notice?) {
        switch notice {
        case .cameraDenied: cameraDenied = true
        case .cameraFailed: attachProblem = L.text("voice.sight.failed")
        case .notSeen: attachProblem = L.text("voice.sight.unsent")
        case .screenFailed: attachProblem = L.text("voice.sight.screen.failed")
        case .screenNotSeen: attachProblem = L.text("voice.sight.screen.unsent")
        case nil: return
        }
        call?.sight?.notice = nil
    }
    #endif

    private var showsBrowser: Bool { live != nil || phone != nil }
    private var showsBottomBar: Bool { live?.typing != true && phone == nil }

    private var chrome: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            if let picking = transcriptState.picking {
                RoundPickHeader(count: picking.rounds.count) { stopPicking() }
                    .padding(.top, DesignTokens.Chat.puckTop)
            } else if !showsBrowser {
                header
            }
            #endif
            Spacer(minLength: 0)
            if !showsBrowser { JumpToLatestSpot(state: transcriptState, words: { store.wordsSaid($0, in: threadId) }, jump: { jump(to: $0) }) }
            if let toast {
                ChatToast(text: toast)
                    .padding(.bottom, DesignTokens.Chat.copiedToastLift)
                    .transition(reduceMotion ? .identity : .opacity)
            }
            if let picking = transcriptState.picking {
                pickBar(picking)
            } else if showsBottomBar {
                bottomBar
            }
        }
    }

    private func pickBar(_ picking: RoundPicking) -> some View {
        RoundPickBar(count: picking.rounds.count, delete: { askToDelete(picking.rounds) }, cancel: { stopPicking() })
            .padding(.horizontal, Self.edge)
            #if os(macOS)
            .frame(maxWidth: DesignTokens.Mac.chatColumnMaxWidth + 2 * Self.edge)
            #endif
            .padding(.bottom, composerBottom)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { transcriptState.bottomInset = $0 + DesignTokens.Chat.inputTranscriptGap }
    }

    #if os(macOS)
    private static let edge = DesignTokens.Mac.chatPaddingX
    private var bottomCovered: CGFloat { composerHeight + DesignTokens.Mac.composerBottom }

    private var composerBottom: CGFloat { DesignTokens.Mac.composerBottom }

    private var bottomBar: some View {
        VStack(spacing: 0) {
            ChatPagePart(name: "chat-held", look: pageLook) { heldBar }
            ChatPagePart(name: "chat-composer", look: composerLook) { writing }
        }
        .frame(maxWidth: DesignTokens.Mac.chatColumnMaxWidth + 2 * Self.edge)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
        .padding(.bottom, DesignTokens.Mac.composerBottom)
        .frame(maxWidth: .infinity)
        .onChange(of: bottomCovered, initial: true) { _, taken in
            transcriptState.bottomInset = taken + DesignTokens.Chat.inputTranscriptGap
            bottomBarHeight = taken
        }
    }
    #else
    private static let edge = DesignTokens.Chat.inputInsetX

    private var composerBottom: CGFloat {
        keyboardUp ? DesignTokens.Chat.inputKeyboardGap : DesignTokens.Chat.inputBottom
    }

    private var bottomCovered: CGFloat { composerHeight + composerBottom }

    private var bottomBar: some View {
        VStack(spacing: 0) {
            ChatPagePart(name: "chat-held", look: pageLook) { heldBar }
            ChatPagePart(name: "chat-composer", look: composerLook) { writing }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
        .padding(.bottom, composerBottom)
        .onChange(of: bottomCovered, initial: true) { _, taken in
            transcriptState.bottomInset = taken + DesignTokens.Chat.inputTranscriptGap
            bottomBarHeight = taken
        }
        .onKeyboardChange { up, seconds in
            guard up != keyboardUp else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: seconds)) { keyboardUp = up }
        }
    }
    #endif

    private var writing: some View {
        VStack(spacing: 0) {
            heldSecret
            skillOffers
            composer
                .chatTextSetting()
                .padding(.horizontal, Self.edge)
        }
    }

    @ViewBuilder
    private var heldBar: some View {
        if let held = store.held[threadId], !held.isEmpty {
            HeldActionsBar(entries: held, working: store.withdrawingHeld) { ids in
                Task { await store.withdrawHeld(ids, in: threadId) }
            }
            .padding(.horizontal, Self.edge)
            .padding(.bottom, DesignTokens.Chat.listMarkerGap)
            .transition(reduceMotion ? .identity : .opacity)
        }
    }

    @ViewBuilder
    private var heldSecret: some View {
        if let held = draft.held {
            HeldSecretBar(place: held.place, cardWaiting: passwordCardWaiting) {
                deliver(draft.text, checked: true)
            } keep: {
                inputFocused = false
                keeping = SecretToKeep(password: held.value)
            }
            .padding(DesignTokens.Size.composerInsetX)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
            .padding(.horizontal, Self.edge)
            .padding(.bottom, DesignTokens.Chat.listMarkerGap)
            .transition(reduceMotion ? .identity : .opacity)
        }
    }

    @ViewBuilder
    private var skillOffers: some View {
        if !dictating {
            SkillOffers(draft: draft) { inputFocused = true }
                .padding(.horizontal, Self.edge)
        }
    }

    private var composer: some View {
        #if os(iOS)
        HStack(alignment: .bottom, spacing: TasksLayout.doorGap) {
            tasksButton
            inputBar
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: inputFocused || dictating)
        #else
        inputBar
        #endif
    }

    private var inputBar: some View {
        ChatInputBar(
            draft: draft,
            focused: $inputFocused,
            sending: store.isPreparing(in: threadId),
            answering: store.isAnswering(in: threadId) || (live != nil && store.canStop(in: threadId)),
            quote: replyingTo.map { store.quote(of: $0, picked: draft.picked) },
            voice: voice,
            placeholder: live == nil ? pagePlaceholder ?? L.text("chat.input.placeholder") : L.text("browser.live.say"),
            dictating: dictating,
            talking: talking,
            offline: store.offlineShown,
            openAttach: attachAction,
            attachFrom: attachFrom,
            stop: shownStop,
            cancelQuote: { withAnimation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.composerSwapSeconds)) { draft.quoting = nil } },
            startDictation: startDictation,
            finishDictation: { finishDictation() },
            discardDictation: discardDictation,
            send: submit
        )
    }

    private var inCall: Bool { call?.active(in: threadId) ?? false }

    private var reconnecting: Bool {
        let callIsLost = inCall && call?.connection == .reconnecting
        let callBarSaysSo = callIsLost && !typingInCall
        return !callBarSaysSo && (store.offlineShown || callIsLost)
    }

    private var callStatus: VoiceStatus? {
        guard let call, inCall else { return nil }
        return call.status
    }

    private var talking: ComposerTalk? {
        guard let call else { return nil }
        return ComposerTalk(call: call, inCall: inCall, typing: typingInCall, status: callStatus ?? .connecting, talk: talk, type: typeInCall)
    }

    private func talk() {
        guard let call else { return }
        inputFocused = false
        typingInCall = false
        guard !inCall else { return }
        transcriptState.goToLatest()
        call.start(in: threadId)
    }

    private func typeInCall() {
        typingInCall = true
        Task { inputFocused = true }
    }

    private func show(_ notice: VoiceConversation.Notice?) {
        switch notice {
        case .microphoneDenied:
            microphoneDenied = true
        case .microphoneFailed:
            attachProblem = L.text("voice.problem.microphone")
        case .failed:
            attachProblem = L.text("voice.problem.failed")
        case nil:
            return
        }
        call?.notice = nil
    }

    private var replyingTo: ThreadMessage? {
        draft.quoting.flatMap { store.message($0, in: threadId) }
    }

    private var avatarMood: AvatarMood {
        .chat(
            line: store.newestState(in: threadId),
            offline: store.offlineShown,
            awaitingReply: store.awaitsReply(in: threadId),
            composing: inputFocused && draft.hasWords,
            ownerAwaited: awaitingOwner > 0 || store.phoneWaitsForYou(in: threadId)
        )
    }

    private var shownStop: (() -> Void)? { live == nil ? stopAction : stopFromPicture }

    private var avatarStep: AvatarStep {
        .chat(line: store.newestState(in: threadId), motion: store.newestMotion(in: threadId))
    }

    private var attachAction: (() -> Void)? {
        guard attachLimits != nil else { return nil }
        #if os(iOS)
        return {
            inputFocused = false
            attachOpen = true
        }
        #else
        return { attaching = .files }
        #endif
    }

    private var attachFrom: ((AttachOrigin) -> Void)? {
        #if os(macOS)
        guard attachLimits != nil else { return nil }
        return { attaching = $0 }
        #else
        return nil
        #endif
    }

    private func showAskedBrowser() {
        guard let asked = store.askedBrowser, asked.threadId == threadId else { return }
        store.browserShown()
        showLive(asked)
    }

    private var viewer: ThreadViewers.Viewer { insidePage ? .page(threadId) : .chat }

    private var withLifecycle: some View {
        stage
            .animation(.easeInOut(duration: 0.2), value: reconnecting)
            .himawariScreenBackground()
            .task(id: threadId) {
                transcriptState.showOnlyTheLatest()
                transcriptState.deleted = nil
                transcriptState.picking = startsPicking.map { RoundPicking(rounds: $0) }
                MainThreadWatch.start()
                store.watch(threadId, by: viewer)
                await store.load(threadId)
                await store.refreshHeld(threadId)
            }
            .onDisappear {
                store.unwatch(by: viewer)
                transcriptState.deleted = nil
                if dictating { finishDictation(thenType: false) } else { Task { await voice?.cancel() } }
            }
            .onChange(of: startsWithAttachments, initial: true) { _, chosen in
                if draft.attachments.isEmpty, !chosen.isEmpty { draft.attachments = chosen }
            }
            .onAppear {
                if startsDictating { startDictation() }
                #if os(iOS)
                if opensAttachSheet, attachLimits != nil { attachOpen = true }
                #endif
                if showsCopied { toast = L.text("chat.copied") }
                if let startsReplyTo { draft.quoting = startsReplyTo }
                if let opensSelectText { transcriptState.selecting = opensSelectText }
            }
    }

    private var unseen: some View {
        Color.clear
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private var followUps: some View {
        unseen
            .alert(L.text("held.failed"), isPresented: Binding(get: { store.failedWithdraw }, set: { store.failedWithdraw = $0 })) {}
            .onChange(of: store.askedBrowser, initial: true) { _, _ in showAskedBrowser() }
            .onChange(of: store.roundsUnderWay(in: threadId)) { before, _ in
                reportDone(since: before)
                transcriptState.expect(store.roundsFinished(since: before, in: threadId))
            }
            .onChange(of: store.answers(ofRounds: transcriptState.expected, in: threadId)) { _, arrived in transcriptState.finished(arrived) }
            .onChange(of: store.messages(in: threadId).count) { _, _ in
                transcriptState.picking?.keep(Set(store.messages(in: threadId).map(ChatRounds.id)))
            }
            .onChange(of: store.workingRunId(in: threadId)) { _, _ in stopOnceTheRunAppears() }
            .onChange(of: store.isAnswering(in: threadId)) { _, _ in stopOnceTheRunAppears() }
            .onChange(of: pageAskedFor?.id) { _, asked in
                if asked != nil { showPageAskedFor() }
            }
    }

    #if os(macOS)
    private var macCommands: some View {
        unseen
            .toolbar {
                if !insidePage {
                    ChatToolbar(store: store, threadId: threadId, mood: avatarMood, step: avatarStep) { side.toggle(.background) }
                }
            }
            .focusedSceneValue(\.chatCommands, ChatCommands(
                addAttachment: attachAction,
                showBackground: insidePage || store.ongoingOutline(in: threadId).strip == nil ? nil : { side.toggle(.background) },
                stop: shownStop
            ))
    }
    #endif

    private var problemShown: Binding<Bool> {
        Binding(get: { attachProblem != nil }, set: { if !$0 { attachProblem = nil; attachProblemDetail = nil } })
    }

    private var withAlerts: some View {
        withLifecycle
            .alert(attachProblem ?? "", isPresented: problemShown) {
                Button(L.text("common.ok"), role: .cancel) {}
            } message: {
                if let attachProblemDetail { Text(attachProblemDetail) }
            }
            #if os(iOS)
            .alert(L.text("chat.dictate.denied"), isPresented: $microphoneDenied) {
                Button(L.text("attach.recent.settings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                Button(L.text("common.cancel"), role: .cancel) {}
            }
            .alert(L.text("voice.sight.denied"), isPresented: $cameraDenied) {
                Button(L.text("attach.recent.settings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                Button(L.text("common.cancel"), role: .cancel) {}
            }
            .onChange(of: call?.sight?.notice, initial: true) { _, notice in show(notice) }
            .sheet(isPresented: $attachOpen) { attachSheet }
            #else
            .modifier(MacAttaching(limits: attachLimits, source: $attaching, dropping: $dropping, room: attachRoom, add: attach, failed: { show($0) }))
            #endif
            .sheet(item: $askingToDelete) { deletionSheet($0) }
    }

    #if os(iOS)
    @ViewBuilder
    private var attachSheet: some View {
        if let attachLimits {
            AttachSheet(limits: attachLimits, chosen: draft.attachments, readsPhotoLibrary: readsPhotoLibrary) { picked in
                if !draft.attach(picked, limit: attachLimits.perMessage) { attachProblem = L.format("attach.problem.tooMany", attachLimits.perMessage) }
            } remove: { id in
                draft.detach(id)
            } close: {
                attachOpen = false
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
    #endif

    private var withCall: some View {
        withAlerts
            .onChange(of: call?.notice, initial: true) { _, notice in show(notice) }
            .onChange(of: inCall) { _, _ in typingInCall = false }
    }

    private var withFeed: some View {
        withCall
            .task(id: toastCount) {
                guard toastCount > 0 else { return }
                try? await Task.sleep(for: .seconds(ChatToast.seconds))
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { toast = nil }
            }
            .sheet(item: $keeping) { secret in
                keepsSecret?(secret.password, secretKept) { keeping = nil }
                    .environment(\.openBrowserLive, openFromPage)
            }
            #if os(iOS)
            .sheet(item: $shownWhy) { shown in
                WhySheet(
                    explanation: shown.spoken ? explainSpoken?(shown.message) : nil,
                    recalled: recalledItems(shown.message),
                    jump: whyJump,
                    close: { shownWhy = nil }
                )
                .presentationDetents([.medium, .large])
                .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                .presentationBackground(Color.hmBackground)
            }
            .sheet(item: $changing) { file in
                if let fileChanges {
                    NavigationStack {
                        fileChanges.page(file)
                            .toolbar {
                                ToolbarItem(placement: .cancellationAction) {
                                    Button(L.text("chat.file.changes.close")) { changing = nil }
                                }
                            }
                    }
                    .roomOnMac()
                    .presentationBackground(Color.hmBackground)
                }
            }
            .sheet(item: $noting) { noted in
                if let fileChanges {
                    NavigationStack {
                        NotedFilesPage(noted: noted, changes: fileChanges)
                            .toolbar {
                                ToolbarItem(placement: .cancellationAction) {
                                    Button(L.text("chat.file.changes.close")) { noting = nil }
                                }
                            }
                    }
                    .roomOnMac()
                    .presentationBackground(Color.hmBackground)
                }
            }
            .sheet(item: $shownReceipt) { shown in
                ReceiptSheet(store: store, threadId: threadId, messageId: shown.id) { shownReceipt = nil }
                    .roomOnMac()
                    .presentationDetents([.medium, .large])
                    .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                    .presentationBackground(Color.hmBackground)
            }
            .sheet(item: $shownSteps) { shown in
                RoundSheet(store: store, threadId: threadId, runId: shown.runId) { shownSteps = nil }
                    .roomOnMac()
                    .onAppear { Haptics.shared.report(.sheetSettled) }
                    .presentationDetents([.medium, .large])
                    .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                    .presentationBackground(Color.hmBackground)
            }
            .fullScreenCover(item: $safari) { link in
                SafariView(url: link.url).ignoresSafeArea()
            }
            .fileViewer($viewing)
            #endif
            #if os(macOS)
            .toolbar(removing: insidePage ? nil : .title)
            .modifier(ChatTitleBar(isShown: !insidePage))
            .modifier(ChatSideInspector(side: side, coversTheChat: insidePage) { page in sidePage(page) })
            .onChange(of: threadId) { _, _ in side.close() }
            #endif
            .onChange(of: looking, initial: true) { _, looking in
                lookingSince = looking ? store.serverNow : .distantFuture
            }
    }

    private func copyToPasteboard(_ text: String) {
        SystemCopy.write(text)
        Haptics.shared.report(.copied)
        show(toast: L.text("chat.copied"))
    }

    private func show(toast text: String) {
        withAnimation(reduceMotion ? nil : .easeIn(duration: 0.15)) { toast = text }
        toastCount += 1
    }

    private func secretKept(_ said: PasswordSaid) {
        keeping = nil
        draft.takeOutHeld(standing: HeldSecretWords.standing(said.outcome))
        if !said.inChat, said.outcome.isInVault { show(toast: HeldSecretWords.kept) }
        if draft.hasWords { deliver(draft.text) }
    }

    private func menu(for message: ThreadMessage, choices: WordsChoices? = nil) -> MessageMenuActions? {
        guard message.role != .system, let raw = store.texts[message.contentRef] else { return nil }
        let fromAgent = message.role == .agent
        return MessageMenuActions(
            reply: { startReply(to: message) },
            copy: { copyToPasteboard(MessageCopy.text(raw, fromAgent: fromAgent)) },
            select: selectAction(for: message),
            quote: { range, shown in quote(range, of: shown, in: message, written: raw) },
            why: explains(message) ? { showWhy(ShownWhy(message: message, spoken: explainsSpoken(message))) } : nil,
            steps: stepsAction(for: message),
            words: choices.map { wordsActions(for: message.messageId, choices: $0) },
            delete: !deletesRounds ? nil : { askToDelete([ChatRounds.id(of: message)]) },
            sentAt: BubbleDates.date(message.committedAt)
        )
    }

    private func wordsActions(for messageId: String, choices: WordsChoices) -> WordsMenuActions {
        WordsMenuActions(choices: choices, move: placeWords.map { place in { move(messageId, to: $0, by: place) } }) {
            showReceipt(ShownReceipt(id: messageId))
        }
    }

    private func move(_ messageId: String, to jobRunId: String?, by place: @escaping PlaceWords) {
        Task {
            do {
                try await store.placeWords(messageId, changing: jobRunId, in: threadId, by: place)
            } catch {
                AccessibilityNotification.Announcement(L.text("receipt.failed")).post()
            }
        }
    }

    private var deletesRounds: Bool { roundDeletion != nil && !insidePage }

    private func askToDelete(_ rounds: Set<String>) {
        inputFocused = false
        askingToDelete = ChatRoundPick(threadId: threadId, rounds: rounds, messages: store.messages(in: threadId)).map { .rounds($0) }
    }

    private func startPicking(_ pick: ChatRoundPick) {
        let chosen = Set(pick.messageIds)
        transcriptState.selecting = nil
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            transcriptState.picking = RoundPicking(rounds: Set(store.messages(in: threadId).filter { chosen.contains($0.messageId) }.map(ChatRounds.id)))
        }
    }

    private func chooseMore(than pick: ChatDeletionPick) -> (() -> Void)? {
        guard transcriptState.picking == nil, case .rounds(let rounds) = pick else { return nil }
        return { startPicking(rounds) }
    }

    private func stopPicking() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { transcriptState.picking = nil }
    }

    @ViewBuilder
    private func deletionSheet(_ pick: ChatDeletionPick) -> some View {
        if let roundDeletion {
            roundDeletion.sheet(pick, chooseMore(than: pick), { askingToDelete = nil }) { deleted in
                askingToDelete = nil
                stopPicking()
                transcriptState.deleted = deleted
                Task { await store.load(threadId) }
            }
        }
    }

    private func putBack() {
        guard let roundDeletion, let deleted = transcriptState.deleted, !transcriptState.puttingBack else { return }
        transcriptState.puttingBack = true
        Task {
            defer { transcriptState.puttingBack = false }
            do {
                try await roundDeletion.putBack(deleted.pick.id)
                await store.load(threadId)
            } catch {
                attachProblem = L.text("chat.deleted.putBackFailed")
            }
        }
    }

    private func stepsAction(for message: ThreadMessage) -> (() -> Void)? {
        guard store.finishedSteps(of: message, in: threadId) != nil, let runId = message.runId else { return nil }
        return { showSteps(ShownSteps(id: message.messageId, runId: runId)) }
    }

    private func selectAction(for message: ThreadMessage) -> (() -> Void)? {
        #if os(iOS)
        return { select(message.messageId) }
        #else
        return nil
        #endif
    }

    private func showWhy(_ why: ShownWhy) {
        #if os(iOS)
        shownWhy = why
        #else
        side.open(.why(why))
        #endif
    }

    private func showSteps(_ steps: ShownSteps) {
        #if os(iOS)
        shownSteps = steps
        #else
        side.open(.steps(steps))
        #endif
    }

    private func showChanges(_ file: MessageFile) {
        #if os(iOS)
        changing = file
        #else
        side.open(.changes(file))
        #endif
    }

    private func showNote(_ noted: NotedFiles) {
        #if os(iOS)
        noting = noted
        #else
        side.open(.note(noted))
        #endif
    }

    private func showReceipt(_ receipt: ShownReceipt) {
        #if os(iOS)
        shownReceipt = receipt
        #else
        side.open(.receipt(receipt))
        #endif
    }

    #if os(macOS)
    private var side: ChatSide { sharedSide ?? ownSide }

    private var attachRoom: Int {
        attachLimits.map { max(0, $0.perMessage - draft.attachments.count) } ?? 0
    }

    private func attach(_ picked: [ChatAttachment]) {
        guard let attachLimits else { return }
        if !draft.attach(picked, limit: attachLimits.perMessage) { attachProblem = L.format("attach.problem.tooMany", attachLimits.perMessage) }
        inputFocused = true
    }

    private func show(_ failure: AttachFailure) {
        if case let .problem(problem) = failure { show(problem) } else { attachProblem = Self.describe(failure) }
    }

    @ViewBuilder
    private func sidePage(_ page: ChatSide.Page) -> some View {
        switch page {
        case .steps(let shown):
            RoundPage(store: store, threadId: threadId, runId: shown.runId)
        case .background:
            BackgroundWorkPage(store: store, threadId: threadId, openApprovals: { openApprovals?() })
        case .file(let file):
            ChatFilePage(store: store, file: file)
        case .changes(let file):
            fileChanges?.page(file)
        case .note(let noted):
            if let fileChanges { NotedFilesPage(noted: noted, changes: fileChanges) }
        case .receipt(let shown):
            ReceiptPage(store: store, threadId: threadId, messageId: shown.id) { side.close() }
        case .why(let shown):
            WhyPage(explanation: shown.spoken ? explainSpoken?(shown.message) : nil, recalled: recalledItems(shown.message), jump: whyJump) { side.close() }
        }
    }
    #endif

    private func explains(_ message: ThreadMessage) -> Bool {
        explainsSpoken(message) || !recalled(message).isEmpty
    }

    private func explainsSpoken(_ message: ThreadMessage) -> Bool {
        message.role == .agent && message.spoken && explainSpoken != nil
    }

    private func recalled(_ message: ThreadMessage) -> [RecalledConversation] {
        guard message.role == .agent, let runId = message.runId else { return [] }
        return store.recalledConversations(for: runId)
    }

    private func recalledItems(_ message: ThreadMessage) -> [RecalledConversationItem] {
        let shown = recalled(message)
        guard !shown.isEmpty else { return [] }
        let messages = store.messages(in: threadId)
        return shown.map { conversation in
            let target = conversation.conversationId == threadId
                ? messages.first { $0.sequence == conversation.sequence }?.messageId
                : nil
            return RecalledConversationItem(conversation: conversation, messageId: target)
        }
    }

    private func startReply(to message: ThreadMessage, picked: PickedWords? = nil) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { draft.quote(message.messageId, picked: picked) }
        inputFocused = true
    }

    private func select(_ id: String) {
        #if os(iOS)
        PickedRange.kept = nil
        #endif
        transcriptState.selecting = id
    }

    private func quote(_ range: NSRange, of shown: String, in message: ThreadMessage, written: String) {
        let body = message.role == .agent ? nil : MessageCopy.text(written, fromAgent: false)
        transcriptState.selecting = nil
        startReply(to: message, picked: PickedWords.find(range, of: shown, in: written, body: body))
    }

    private func codeMenu(for message: ThreadMessage) -> (String) -> MessageMenuActions? {
        let whole = menu(for: message)
        return { code in
            guard let whole else { return nil }
            return MessageMenuActions(reply: whole.reply, copy: { copyToPasteboard(code) }, select: whole.select, why: whole.why, steps: whole.steps, delete: whole.delete)
        }
    }

    #if os(iOS)
    private var header: some View {
        ZStack(alignment: .top) {
            VStack(spacing: DesignTokens.Chat.puckBannerGap) {
                if !insidePage {
                    ChatPagePart(name: "chat-avatar", look: avatarLook) {
                        ChatPuck(state: transcriptState, mood: callStatus?.mood ?? avatarMood, step: avatarStep, open: openHerPage)
                    }
                }
                if reconnecting {
                    ConnectionCapsule.reconnecting
                        .padding(.horizontal, DesignTokens.Chat.bubbleEdge)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { transcriptState.pillsHeight = $0 }
                        .transition(reduceMotion ? .identity : .opacity)
                }
            }
        }
        .padding(.top, DesignTokens.Chat.puckTop)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private var tasksButton: some View {
        if let openTasks, !inputFocused, !dictating {
            ChatPagePart(name: "chat-tasks", look: ChatTasksLook(page: pageLook, waiting: awaitingOwner + owedReady)) {
                TasksButton(waiting: awaitingOwner + owedReady, working: store.ongoingOutline(in: threadId).jobs, open: openTasks)
            }
            .transition(reduceMotion ? .identity : .opacity.combined(with: .scale))
        }
    }
    #endif

    private var doors: TranscriptDoors {
        #if os(iOS)
        TranscriptDoors(
            openLink: { url in
                if openMention?(url) == true { return .handled }
                guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return .systemAction }
                safari = SafariLink(url: url)
                return .handled
            },
            openBrowser: { showLive($0) },
            lift: lift
        )
        #else
        TranscriptDoors(openLink: { openMention?($0) == true ? .handled : .systemAction }, openBrowser: { showLive($0) })
        #endif
    }

    private var approvals: ApprovalCards {
        ApprovalCards(pending: approvalRuns, shown: approvalCard != nil)
    }

    private func jump(to messageId: String, words: PickedWords? = nil) {
        guard let rows = store.rowsFromEnd(ofMessage: messageId, in: threadId, approvals: approvals, captions: call?.captionSpots(in: threadId) ?? [], closedBrowsers: transcriptState.closedBrowsers) else { return }
        transcriptState.jump(to: messageId, words: words, rowsFromEnd: rows)
    }

    private func follow(_ answer: TranscriptLayout.AnsweredBelow) {
        switch answer {
        case let .said(messageId): jump(to: messageId)
        case .writing: transcriptState.goToLatest()
        }
    }

    private func jump(_ quote: BubbleQuote) {
        if let target = quote.targetId { jump(to: target, words: quote.picked) }
    }

    private var whyJump: (String) -> Void {
        { id in
            #if os(iOS)
            shownWhy = nil
            #endif
            jump(to: id)
        }
    }

    private var rowActions: ChatRowActions {
        ChatRowActions(
            menu: { menu(for: $0, choices: $1) },
            codeMenu: { codeMenu(for: $0) },
            copyCode: copyToPasteboard,
            choose: { choose(for: $0) },
            jump: { jump(to: $0) },
            follow: follow,
            jumpToQuote: jump,
            retry: { id in Task { await store.retry(id) } },
            tryAgain: startAgain.map { start in { runId in tryAgain(runId, by: start) } },
            discard: { id in Task { await store.discard(id) } },
            showExecution: { [store, threadId] runId in await store.showExecution(runId, in: threadId) },
            openFile: { openFile($0, in: $1) },
            openFileChanges: Self.changesFromTheCard && fileChanges != nil ? { showChanges($0) } : nil,
            noteChanges: fileChanges,
            openNote: fileChanges == nil ? nil : { showNote($0) },
            openApprovals: openApprovals,
            approvalCard: approvalCard.map { make in { runId in make(runId, { openApprovals?() }, {}) } },
            projectCard: projectCard,
            underMessage: underMessage,
            linkMentions: linkMentions,
            browserPreview: { [store, threadId] runId in
                let opening = BrowserLiveOpening(threadId: threadId, runId: runId, takeOver: false, waitsForBrowser: true)
                return AnyView(BrowserLiveCard(
                    opening: opening,
                    connect: store.browserLiveConnect,
                    standing: { store.latestBrowserRun(in: threadId) == runId ? store.browserLiveStanding(in: threadId, watching: runId) : .idle },
                    paused: { [transcriptState] in transcriptState.pictureOpen },
                    phoneAddress: { [transcriptState] in transcriptState.openedOnPhone[runId] },
                    open: { [transcriptState] in
                        if let address = transcriptState.openedOnPhone[runId] { openOnPhone(address, runId: runId) } else { showLive(opening) }
                    },
                    gone: { [transcriptState] in transcriptState.closedBrowsers.insert(runId) }
                ))
            },
            openSteps: { runId in showSteps(ShownSteps(id: runId, runId: runId)) },
            streamingBubble: { [store, threadId, transcriptState] runId, quote, width, selecting in
                AnyView(StreamingBubble(store: store, threadId: threadId, runId: runId, quote: quote, jump: jump, maxWidth: width, selecting: selecting, select: { select(runId) }, endSelect: { transcriptState.selecting = nil }))
            },
            captionBubble: call.map { call in
                { spot, herWidth, ownerWidth in AnyView(VoiceCaptionBubble(call: call, spot: spot, herWidth: herWidth, ownerWidth: ownerWidth)) }
            },
            endSelect: { transcriptState.selecting = nil },
            pick: !deletesRounds ? nil : { transcriptState.picking?.toggle($0) },
            putBack: putBack
        )
    }

    #if os(iOS)
    private static let changesFromTheCard = false
    #else
    private static let changesFromTheCard = true
    #endif

    #if os(iOS)
    private func changesPage(of file: MessageFile) -> (@MainActor @Sendable () -> AnyView)? {
        guard file.hasEarlierVersions, let page = fileChanges?.page else { return nil }
        return { page(file) }
    }
    #endif

    private func openFile(_ file: MessageFile, in group: [MessageFile]) {
        #if os(iOS)
        let items = group.map { member in
            FileViewerItem(id: member.fileId, name: member.name, mediaType: member.mediaType, sizeBytes: member.sizeBytes, ownerKind: member.kind, changes: changesPage(of: member)) { [store] in
                try await store.openCopy(of: member)
            }
        }
        viewing = FileViewerSession(items: items, startIndex: group.firstIndex(of: file) ?? 0)
        #else
        side.open(.file(file))
        #endif
    }

    private func choose(for message: ThreadMessage) -> (@MainActor (MessageOptions.Item) async throws -> Void)? {
        guard chooseOption != nil || launchOption != nil || roundDeletion != nil else { return nil }
        let threadId = threadId
        let chooseOption = chooseOption
        let launchOption = launchOption
        return { item in
            do {
                if let offered = item.chatDeletion {
                    inputFocused = false
                    askingToDelete = .offered(OfferedDeletionPick(offered: offered, under: message))
                } else if let launch = item.launch {
                    try await launchOption?(launch)
                } else {
                    try await chooseOption?(threadId, message, item)
                }
            } catch {
                guard let problem = await store.whyNotChosen(error, item: item, of: message.messageId, in: threadId) else { return }
                if let reason = Self.describe(problem) {
                    Haptics.shared.report(.taskFailed)
                    attachProblem = reason
                }
                throw problem
            }
        }
    }

    static func describe(_ problem: OptionProblem) -> String? {
        switch problem {
        case .turnedDown: nil
        case .unreachable: L.text("chat.option.unreachable")
        case .outdated: L.text("chat.option.outdated")
        case .failed: L.text("chat.option.failed")
        }
    }

    private var stopAction: (() -> Void)? {
        guard store.isAnswering(in: threadId) else { return nil }
        if store.isPreparing(in: threadId) { return { [store, threadId] in store.withdrawPreparing(in: threadId) } }
        guard stopRun != nil, !stopping, !stopWanted else { return nil }
        return {
            Haptics.shared.report(.stopPressed)
            guard let run = store.workingRun(in: threadId) else {
                stopWanted = true
                return
            }
            stop(run)
        }
    }

    private var stopFromPicture: (() -> Void)? {
        guard stopRun != nil, !stopping, !stopWanted else { return nil }
        guard let run = pictured ?? store.stoppableRun(in: threadId) else { return stopAction }
        return {
            Haptics.shared.report(.stopPressed)
            stop(run)
        }
    }

    private func stop(_ run: ThreadRunSummary) {
        guard let stopRun else { return }
        stopWanted = false
        stopping = true
        Task {
            defer { stopping = false }
            do {
                try await stopRun(threadId, run)
            } catch {
                attachProblem = L.text("chat.stop.failed")
            }
            await store.load(threadId)
        }
    }

    private func tryAgain(_ runId: String, by start: @escaping @Sendable (String, String) async throws -> Void) {
        Task {
            do {
                try await store.tryAgain(runId, in: threadId, by: start)
            } catch {
                attachProblem = L.text("chat.tryAgain.failed")
            }
        }
    }

    private func reportDone(since before: [String: Date]) {
        guard let waited = store.waited(forRoundsDoneSince: before, in: threadId, now: Date()) else { return }
        Haptics.shared.report(.longTaskFinished, ownerViewingThisPage: true, waitedSeconds: waited)
    }

    private func stopOnceTheRunAppears() {
        if !store.isAnswering(in: threadId) {
            stopWanted = false
            return
        }
        guard stopWanted, !stopping, let run = store.workingRun(in: threadId) else { return }
        stop(run)
    }

    private func submit() {
        guard dictating, let voice else {
            dictation.discardPending()
            deliver(draft.text)
            return
        }
        dictating = false
        let shown = draft.text
        draft.text = ""
        Task {
            let text = await dictation.submit(draft: shown) { await voice.finish() }
            if !deliver(text) { draft.putBack(text) }
        }
    }

    @discardableResult
    private func deliver(_ text: String, fromComposer: Bool = true, checked: Bool = false) -> Bool {
        let carried = fromComposer ? draft.attachments : []
        let naming = fromComposer ? draft.skill : nil
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !carried.isEmpty || naming != nil, !store.isPreparing(in: threadId) else { return false }
        if fromComposer, !checked, holdsBack(text) { return true }
        Haptics.shared.report(.messageSent)
        #if DEBUG && os(iOS)
        SendMotionWatch.shared.sent()
        #endif
        let handingBack = fromComposer ? closeLive() : nil
        let written = text
        let replyTo = fromComposer ? replyingTo?.messageId : nil
        let picked = replyTo == nil ? nil : draft.picked
        let text = MessageReply.compose(replyingTo: replyTo, picked: picked, text: NamedSkill.compose(naming, text: text))
        if fromComposer {
            draft.quoting = nil
            draft.skill = nil
            draft.text = ""
        }
        let messageId = OutgoingMessage.newId()
        let requestId = draft.requestId
        store.show(text, attachments: carried, requestId: requestId, in: threadId, messageId: messageId)
        transcriptState.goToLatest()
        if carried.isEmpty {
            Task {
                await handingBack?.value
                await store.send(text, in: threadId, messageId: messageId)
            }
            return true
        }
        draft.detach(carried)
        Task {
            await handingBack?.value
            do {
                try await store.send(text, attachments: carried, requestId: requestId, in: threadId, messageId: messageId)
            } catch {
                draft.putBack(carried)
                if draft.text.isEmpty {
                    draft.text = written
                    if draft.skill == nil { draft.skill = naming }
                    if draft.quoting == nil { draft.quote(replyTo, picked: picked) }
                }
                if let problem = error as? ChatAttachmentProblem { show(problem) }
            }
        }
        return true
    }

    private func holdsBack(_ text: String) -> Bool {
        withAnimation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.composerSwapSeconds)) { draft.holdBack(text, cardWaiting: passwordCardWaiting) }
    }

    static func describe(_ problem: ChatAttachmentProblem) -> String {
        switch problem {
        case .serverOutdated: L.text("attach.problem.outdated")
        case let .tooMany(limit): L.format("attach.problem.tooMany", limit)
        case .tooLarge: L.text("attach.problem.tooLarge")
        case let .fileTooLarge(bytes, limit): L.format("attach.problem.fileTooLarge", ChatFileSize.text(bytes), ChatFileSize.text(limit))
        case .fileUnreadable: L.text("attach.problem.unreadable")
        case .uploadFailed: L.text("attach.problem.upload")
        case .refused: L.text("attach.problem.refused")
        case .imagesUnsupported: L.text("attach.problem.images")
        }
    }

    private func show(_ problem: ChatAttachmentProblem) {
        if let title = Self.title(problem) {
            attachProblemDetail = Self.describe(problem)
            attachProblem = title
        } else {
            attachProblemDetail = nil
            attachProblem = Self.describe(problem)
        }
    }

    static func title(_ problem: ChatAttachmentProblem) -> String? {
        if case .fileTooLarge = problem { return L.text("attach.problem.fileTooLarge.title") }
        return nil
    }

    static func describe(_ failure: AttachFailure) -> String {
        switch failure {
        case .noLocation: L.text("attach.problem.location")
        case let .problem(problem): describe(problem)
        case .unreadable: L.text("attach.problem.unreadable")
        case .imagesUnsupported: L.text("attach.problem.images")
        }
    }

    private func startDictation() {
        guard let voice, !dictating else { return }
        inputFocused = false
        dictating = true
        dictation.begin(draft: draft.text)
        Task {
            do {
                try await voice.start { text in
                    if let shown = dictation.live(text) { draft.text = shown }
                }
            } catch {
                guard dictating else { return }
                dictating = false
                draft.text = dictation.discard()
                if case ChatVoiceProblem.microphoneDenied = error {
                    microphoneDenied = true
                } else {
                    attachProblem = L.text("chat.dictate.failed")
                }
            }
        }
    }

    private func finishDictation(thenType: Bool = true) {
        guard let voice, dictating else { return }
        dictating = false
        if thenType { inputFocused = true }
        let shown = draft.text
        Task {
            if let said = await dictation.stop(finish: { await voice.finish() }), draft.text == shown { draft.text = said }
        }
    }

    private func discardDictation() {
        guard let voice, dictating else { return }
        dictating = false
        draft.text = dictation.discard()
        Task { await voice.cancel() }
    }
}

struct ChatRowActions {
    let menu: (ThreadMessage, WordsChoices?) -> MessageMenuActions?
    let codeMenu: (ThreadMessage) -> (String) -> MessageMenuActions?
    let copyCode: (String) -> Void
    let choose: (ThreadMessage) -> (@MainActor (MessageOptions.Item) async throws -> Void)?
    let jump: (String) -> Void
    let follow: (TranscriptLayout.AnsweredBelow) -> Void
    let jumpToQuote: (BubbleQuote) -> Void
    let retry: (String) -> Void
    let tryAgain: ((String) -> Void)?
    let discard: (String) -> Void
    let showExecution: (String) async -> Void
    let openFile: (_ file: MessageFile, _ group: [MessageFile]) -> Void
    let openFileChanges: ((MessageFile) -> Void)?
    let noteChanges: ChatFileChanges?
    let openNote: ((NotedFiles) -> Void)?
    let openApprovals: (() -> Void)?
    let approvalCard: ((String) -> AnyView)?
    let projectCard: (@MainActor (String) -> AnyView)?
    let underMessage: (@MainActor (_ messageId: String) -> AnyView)?
    let linkMentions: (@MainActor (_ text: String, _ projectIds: [String]) -> String)?
    let browserPreview: ((String) -> AnyView)?
    let openSteps: (String) -> Void
    let streamingBubble: (_ runId: String, _ quote: BubbleQuote?, _ width: CGFloat, _ selecting: Bool) -> AnyView
    let captionBubble: ((_ spot: VoiceCaptions.Spot, _ herWidth: CGFloat, _ ownerWidth: CGFloat) -> AnyView)?
    let endSelect: () -> Void
    let pick: ((String) -> Void)?
    let putBack: () -> Void

    struct Offers: Equatable, Sendable {
        let openFileChanges: Bool
        let openApprovals: Bool
        let approvalCard: Bool
        let browserPreview: Bool
        let deletesRounds: Bool
    }

    var offers: Offers {
        Offers(
            openFileChanges: openFileChanges != nil,
            openApprovals: openApprovals != nil,
            approvalCard: approvalCard != nil,
            browserPreview: browserPreview != nil,
            deletesRounds: pick != nil
        )
    }
}

struct ChatRowView: View, Equatable {
    nonisolated let model: ChatRowModel
    let actions: ChatRowActions
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric private var textScale: CGFloat = 1

    nonisolated static func == (lhs: ChatRowView, rhs: ChatRowView) -> Bool {
        lhs.model == rhs.model
    }

    var body: some View {
        VStack(spacing: 0) {
            if let time = model.placement.timeAbove {
                BubbleTimeLine(date: time)
            }
            if let mark = model.mark, let pick = actions.pick {
                RoundMarkedRow(mark: mark, pick: pick) { content }
            } else {
                content
            }
        }
        .padding(.top, gap(model.placement.gapAbove))
    }

    private func gap(_ gap: BubbleGap) -> CGFloat {
        let distance = switch gap {
        case .none: CGFloat.zero
        case .sameMatter: DesignTokens.Chat.bubbleSameMatterGap
        case .answer: DesignTokens.Chat.bubbleAnswerGap
        case .newMatter: DesignTokens.Chat.bubbleNewMatterGap
        }
        return distance * min(max(textScale, 1), DesignTokens.Chat.bubbleGapLargestScale)
    }

    private var flashesWhole: Bool {
        #if os(iOS)
        model.flashing && model.pointed == nil
        #else
        model.flashing
        #endif
    }

    @ViewBuilder
    private var content: some View {
        switch model.row {
        case let .message(message):
            messageRow(message)
                .background {
                    RoundedRectangle(cornerRadius: DesignTokens.Chat.bubbleRadius, style: .continuous)
                        .fill(Color.hmReplyBar.opacity(flashesWhole ? DesignTokens.Chat.replyFlashOpacity : 0))
                        .padding(-DesignTokens.Chat.replyQuoteGap)
                }
                .task(id: message.messageId) {
                    if message.role == .agent, let runId = message.runId { await actions.showExecution(runId) }
                }
        case let .receipt(receipt):
            ReceiptLine(receipt: receipt, maxWidth: model.ownerWidth)
        case let .job(job):
            if job.line.isFailed, let tryAgain = actions.tryAgain {
                VStack(alignment: .leading, spacing: DesignTokens.ProcessRow.gap) {
                    jobRow(job)
                    Button(L.text("process.retry")) { tryAgain(job.runId) }
                        .buttonStyle(.bordered)
                        .tint(Color.hmText)
                        .accessibilityIdentifier("process.retry")
                }
            } else {
                jobRow(job)
            }
        case let .sent(message):
            OwnerBubble(text: message.text, quote: model.quote, maxWidth: model.ownerWidth)
        case .awaiting:
            ProcessLineLabel(icon: .working, text: nil)
                .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
        case let .approvals(runId, _):
            if let card = actions.approvalCard {
                card(runId)
            }
        case let .deleted(rounds):
            DeletedRoundsLine(rounds: rounds, working: model.puttingBack, putBack: actions.putBack)
        case let .browser(runId):
            if let card = actions.browserPreview {
                card(runId)
            }
        case let .streaming(runId):
            actions.streamingBubble(runId, model.quote, model.herWidth, model.selecting)
        case let .caption(spot):
            if let bubble = actions.captionBubble {
                bubble(spot, model.herWidth, model.ownerWidth)
            }
        case let .queued(item):
            QueuedMessageRow(item: item, online: model.online, quote: model.quote, maxWidth: model.ownerWidth) {
                actions.retry(item.id)
            } discard: {
                actions.discard(item.id)
            }
        }
    }

    @ViewBuilder
    private func jobRow(_ job: JobRow) -> some View {
        if let answer = job.answeredBelow {
            AnsweredBelowLine { actions.follow(answer) }
        } else if job.line == .waiting, actions.approvalCard == nil, let open = actions.openApprovals {
            Button(action: open) {
                ProcessRowView(line: job.line)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.bordered)
        } else {
            ProcessRowView(
                line: job.line,
                step: job.step,
                stoppedAt: job.stoppedAt,
                hasSteps: job.hasSteps,
                refusal: job.refusal,
                inset: DesignTokens.Chat.bubblePaddingX,
                openSteps: { actions.openSteps(job.runId) }
            )
            .task(id: job.runId) { await actions.showExecution(job.runId) }
        }
    }

    @ViewBuilder
    private func messageRow(_ message: ThreadMessage) -> some View {
        let text = model.text ?? ""
        switch message.role {
        case .agent where message.moved?.direction == .toMain:
            MovedToMainLine()
        case .agent:
            VStack(alignment: .leading, spacing: gap(.sameMatter)) {
                #if os(macOS)
                if !model.steps.isEmpty, let runId = message.runId {
                    StepsLine(steps: model.steps) { actions.openSteps(runId) }
                }
                #endif
                VStack(spacing: gap(.sameMatter)) {
                    if let app = message.sentToChatApp {
                        ChatAppCaption(text: L.format("chat.sent.to.app", app), side: .her)
                    }
                    HerBubble(text: actions.linkMentions?(text, message.projects) ?? text, quote: model.quote, jump: actions.jumpToQuote, failed: message.status == .failed, maxWidth: model.herWidth, copyCode: actions.copyCode, codeMenu: actions.codeMenu(message), menu: actions.menu(message, nil), selecting: model.selecting, pointed: model.pointed, endSelect: actions.endSelect, sentAt: BubbleDates.date(message.committedAt), drawings: model.drawings, openFile: { actions.openFile($0, message.files.contains($0) ? message.files : [$0]) })
                }
                if message.call?.endsWhereItStopped == true {
                    VoiceCutLine()
                }
                let cards = message.files.filter { !model.drawings.values.contains($0) || !DrawingStage.shared.draws($0) }
                if !cards.isEmpty {
                    MessageFilesView(files: cards, open: actions.openFile, openChanges: actions.openFileChanges)
                        .frame(maxWidth: model.herWidth, alignment: .leading)
                }
                if let card = actions.projectCard {
                    ForEach(model.projects, id: \.self) { card($0) }
                }
                if let under = actions.underMessage {
                    under(message.messageId)
                }
                ForEach(message.memoryNotices) { notice in
                    MemoryNoticeLine(notice: notice)
                }
                if !message.letters.isEmpty {
                    LettersLine(letters: message.letters)
                }
                if let substitution = model.substitution {
                    ModelSubstitutionLine(substitution: substitution)
                        .frame(maxWidth: model.herWidth, alignment: .leading)
                }
                ForEach(message.skillNotices) { notice in
                    SkillNoticeLine(notice: notice)
                }
                if !message.owedNotices.isEmpty {
                    OwedNoticeLine(notices: message.owedNotices)
                }
                if !message.waitNotices.isEmpty {
                    WaitNoticeLine(notices: message.waitNotices)
                }
                ForEach(message.soulNotices) { notice in
                    SoulNoticeCard(notice: notice)
                        .frame(maxWidth: model.herWidth, alignment: .leading)
                }
                if let options = message.options, !model.optionsAnswered {
                    MessageOptionsView(options: options, choose: actions.choose(message))
                        .transition(.opacity.combined(with: .move(edge: .top)))
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: model.optionsAnswered)
        case .owner where message.chosenFrom != nil:
            ChosenOptionBubble(text: text, maxWidth: model.ownerWidth, sentAt: BubbleDates.date(message.committedAt))
        case .owner:
            VStack(spacing: gap(.sameMatter)) {
                if let app = message.fromChatApp {
                    ChatAppCaption(text: L.format("chat.from.app", app), side: .owner)
                }
                if message.saidInMainChat {
                    ChatAppCaption(text: L.text("chat.said.in.main"), side: .owner)
                }
                if let moved = message.moved, moved.direction == .fromProject {
                    ChatAppCaption(text: L.format("chat.said.in.project", moved.project), side: .owner)
                }
                OwnerBubble(text: text, quote: model.quote, jump: actions.jumpToQuote, maxWidth: model.ownerWidth, menu: actions.menu(message, model.choices), selecting: model.selecting, pointed: model.pointed, endSelect: actions.endSelect, sentAt: BubbleDates.date(message.committedAt))
                if message.moved?.direction == .toMain {
                    MovedToMainLine()
                }
            }
        case .system where !message.files.isEmpty:
            FileChangeNote(message: message, changes: actions.noteChanges, open: actions.openNote)
                .frame(maxWidth: model.herWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .system:
            Text(text)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct StreamingBubble: View {
    let store: ChatStore
    let threadId: String
    let runId: String
    let quote: BubbleQuote?
    let jump: (BubbleQuote) -> Void
    let maxWidth: CGFloat
    var selecting = false
    var select: () -> Void = {}
    var endSelect: () -> Void = {}
    @State private var paced: (text: String, at: Date)?

    private static let pace: TimeInterval = 0.3

    var body: some View {
        let text = store.streamingText(ofRun: runId, in: threadId) ?? ""
        HerBubble(text: selecting ? paced?.text ?? text : text, quote: quote, jump: jump, streaming: true, maxWidth: maxWidth, pickWord: select, selecting: selecting, endSelect: endSelect)
            .onChange(of: selecting ? text : "") { _, new in
                let now = Date()
                if new.isEmpty {
                    paced = nil
                } else if paced.map({ now.timeIntervalSince($0.at) >= Self.pace }) ?? true {
                    paced = (new, now)
                }
            }
            #if DEBUG
            .onAppear { E2ETiming.shared.streamed(text) }
            .onChange(of: text) { _, new in E2ETiming.shared.streamed(new) }
            #endif
    }
}

struct HerBubble: View {
    let text: String
    var quote: BubbleQuote?
    var jump: (BubbleQuote) -> Void = { _ in }
    var streaming = false
    var failed = false
    let maxWidth: CGFloat
    var copyCode: (String) -> Void = { _ in }
    var codeMenu: (String) -> MessageMenuActions? = { _ in nil }
    var menu: MessageMenuActions?
    var pickWord: (() -> Void)?
    var selecting = false
    var pointed: PickedWords?
    var endSelect: () -> Void = {}
    var sentAt: Date?
    var drawings: [String: MessageFile] = [:]
    var openFile: (MessageFile) -> Void = { _ in }
    #if os(iOS)
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    #endif

    var body: some View {
        answer
            #if os(iOS)
            .swipesToReply(selecting || streaming ? nil : menu?.reply)
            #endif
            .frame(maxWidth: maxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .sentTime(sentAt)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(L.text("chat.bubble.her")))
    }

    private var answer: some View {
        #if os(iOS)
        let width = AnswerStyle.contentWidth(herWidth: maxWidth, dynamicType: dynamicTypeSize)
        return quoted(lifted: false) {
            AnswerBody(text: text, streaming: streaming, muted: failed, width: width, copyCode: copyCode, codeMenu: codeMenu, pickWord: pickWord ?? menu?.select, pointed: pointed, picks: selecting ? AnswerPicks(quote: menu?.quote, end: endSelect) : nil, drawings: drawings, openFile: openFile)
        }
        .bubble(.her, menu: menu, lifted: AnyView(quoted(lifted: true) { AnswerBody(text: text, muted: failed, width: width, drawings: drawings, showsLikeness: true) }))
        #else
        quoted(lifted: false) {
            AnswerText(text: text, streaming: streaming, muted: failed, copyCode: copyCode, drawings: drawings, openFile: openFile)
        }
        .bubble(.her, menu: menu)
        #endif
    }

    @ViewBuilder
    private func quoted<Words: View>(lifted: Bool, @ViewBuilder _ words: () -> Words) -> some View {
        if let quote {
            VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
                if quote.targetId != nil, !lifted {
                    Button { jump(quote) } label: { ReplyQuoteView(quote: quote, lines: 1).frame(minHeight: DesignTokens.Size.minTapTarget).contentShape(Rectangle()) }
                        .buttonStyle(.pressable)
                        .accessibilityHint(Text(L.text("process.question.hint")))
                        .accessibilityIdentifier("chat.answer.question")
                } else {
                    ReplyQuoteView(quote: quote, lines: 1).frame(minHeight: DesignTokens.Size.minTapTarget)
                }
                words()
            }
        } else {
            words()
        }
    }
}

struct OwnerBubble: View {
    let text: String
    var quote: BubbleQuote?
    var jump: (BubbleQuote) -> Void = { _ in }
    var maxWidth: CGFloat = DesignTokens.Size.bubbleMaxWidth
    var menu: MessageMenuActions?
    var selecting = false
    var pointed: PickedWords?
    var endSelect: () -> Void = {}
    var sentAt: Date?

    var body: some View {
        let shown = MessageAttachments.shown(text)
        let attachments = SentAttachment.all(in: text)
        let skill = NamedSkill.inMessage(text)
        VStack(alignment: .trailing, spacing: DesignTokens.Chat.listGap) {
            if !attachments.isEmpty {
                SentAttachmentGrid(attachments: attachments, width: maxWidth)
            }
            if quote != nil || skill != nil || !shown.text.isEmpty {
                words(shown.text, lifted: false)
                    .bubble(.owner, menu: menu, lifted: AnyView(words(shown.text, lifted: true)))
                    .frame(maxWidth: maxWidth, alignment: .trailing)
            }
        }
        #if os(iOS)
        .swipesToReply(selecting ? nil : menu?.reply)
        #endif
        .frame(maxWidth: .infinity, alignment: .trailing)
        .sentTime(sentAt)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(L.text("chat.bubble.owner")))
    }
}

extension OwnerBubble {
    fileprivate func words(_ shown: String, lifted: Bool) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            if let quote {
                if quote.targetId != nil, !lifted {
                    Button { jump(quote) } label: { ReplyQuoteView(quote: quote, lines: 2, onInk: true) }
                        .buttonStyle(.pressable)
                        .padding(.bottom, DesignTokens.Chat.listGap)
                } else {
                    ReplyQuoteView(quote: quote, lines: 2, onInk: true)
                        .padding(.bottom, DesignTokens.Chat.listGap)
                }
            }
            if let skill = NamedSkill.inMessage(text) {
                BubbleSkillTag(title: skill.title)
            }
            if !shown.isEmpty {
                if lifted {
                    ChatWords(shown, DesignTokens.TypeScale.bubble)
                } else {
                    ownerText(shown)
                }
            }
        }
        .foregroundStyle(Color.hmOnBubbleOwner)
        .tint(Color.hmOnBubbleOwner)
    }

    @ViewBuilder
    fileprivate func ownerText(_ shown: String) -> some View {
        #if os(iOS)
        let words = ChatWords(shown, DesignTokens.TypeScale.bubble, pointed: pointed.flatMap { $0.shown(in: shown, written: text, body: shown) })
        Group {
            if let menu {
                words.gesture(WordTap { if TapTrail.count == 2 { menu.select?() } })
            } else {
                words
            }
        }
        .modifier(OwnerPicking(text: shown, selecting: selecting, quote: menu?.quote, end: endSelect))
        #else
        ChatWords(shown, DesignTokens.TypeScale.bubble)
            .textSelection(.enabled)
        #endif
    }
}

struct QueuedMessageRow: View {
    let item: OutboxItem
    let online: Bool
    var quote: BubbleQuote?
    var maxWidth: CGFloat = DesignTokens.Size.bubbleMaxWidth
    let retry: () -> Void
    let discard: () -> Void
    @Environment(\.chatPreparingProblem) private var preparingProblem
    @Environment(\.chatFileStatus) private var fileStatus

    var body: some View {
        let upload = PhotoUpload.all(in: item.message.text) { fileStatus?($0) }
        VStack(alignment: .trailing, spacing: 6) {
            OwnerBubble(text: item.message.text, quote: quote, maxWidth: maxWidth)
            Group {
                switch item.state {
                case .failed where upload?.paused == true:
                    HStack(spacing: 12) {
                        Text(upload?.line(online: online) ?? "")
                            .foregroundStyle(Color.hmDanger)
                        choice("chat.queued.discard", action: discard)
                    }
                case .failed:
                    HStack(spacing: 12) {
                        Text(preparingProblem?(item.id) ?? L.text("chat.queued.failed"))
                            .foregroundStyle(Color.hmDanger)
                        choice("chat.queued.retry", action: retry)
                        choice("chat.queued.discard", action: discard)
                    }
                case .waiting where !online || item.attempts > 0:
                    HStack(spacing: 12) {
                        Text(L.text("chat.queued.offline"))
                            .foregroundStyle(Color.hmDanger)
                        choice("chat.queued.retryNow", action: retry)
                    }
                case .waiting, .sending:
                    Text(upload?.line(online: online) ?? L.text("chat.queued.sending"))
                        .monospacedDigit()
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .hmType(DesignTokens.TypeScale.caption)
            .frame(minHeight: DesignTokens.Size.minTapTarget)
            .contentShape(Rectangle())
            .padding(.vertical, -(DesignTokens.Size.minTapTarget - (DesignTokens.TypeScale.caption.lineHeight ?? DesignTokens.Size.minTapTarget)) / 2)
            .padding(.trailing, 6)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func choice(_ words: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(L.text(words))
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmText)
                .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                .contentShape(Rectangle())
        }
    }
}
