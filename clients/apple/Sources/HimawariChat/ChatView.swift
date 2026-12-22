import HimawariCore
import HimawariDesign
import SwiftUI
#if os(iOS)
import QuickLook
#elseif os(macOS)
import AppKit
#endif

public struct ChatView: View {
    private let store: ChatStore
    private let openHerPage: (() -> Void)?
    private let threadId: String
    @State private var draft = ""
    @FocusState private var inputFocused: Bool
    @PuckSide private var puckSide: CGFloat
    @Environment(\.transcriptScrollsToTopAfter) private var scrollToTopAfter
    @Environment(\.chatVoice) private var voice
    @Environment(\.chatOpensAttachSheet) private var opensAttachSheet
    @Environment(\.chatReadsPhotoLibrary) private var readsPhotoLibrary
    @Environment(\.chatStartsWithAttachments) private var startsWithAttachments
    @Environment(\.chatOpensSelectText) private var opensSelectText
    @Environment(\.chatShowsCopied) private var showsCopied
    @Environment(\.chatStartsReplyTo) private var startsReplyTo
    @Environment(\.chatAttachLimits) private var attachLimits
    @Environment(\.chatStopRun) private var stopRun
    @Environment(\.chatRoundDeletion) private var roundDeletion
    @Environment(\.chatStartsPicking) private var startsPicking
    @Environment(\.chatChooseOption) private var chooseOption
    @Environment(\.chatLaunchOption) private var launchOption
    @State private var shownWhy: ShownWhy?
    @Environment(\.chatOwnerAwaited) private var ownerAwaited
    @Environment(\.chatApprovalCard) private var approvalCard
    @Environment(\.chatApprovalRuns) private var approvalRuns
    @Environment(\.chatBrowserHandBack) private var browserHandBack
    @State private var liveOpening: BrowserLiveOpening?
    @State private var stopping = false
    @State private var stopWanted = false
    @State private var attachments: [ChatAttachment] = []
    @State private var attachOpen = false
    @State private var aboveComposerHeight: CGFloat = 0
    @State private var attachProblem: String?
    @State private var attachProblemDetail: String?
    @State private var sendRequestId = OutgoingMessage.newId()
    @State private var dictating = false
    @State private var dictation = DictationDraft()
    @State private var selecting: SelectableMessage?
    @State private var timeReveal = TimeReveal()
    @ScaledMetric(relativeTo: .caption) private var timeRevealWidth: CGFloat = 64
    @State private var shownSteps: ShownSteps?
    @State private var farFromLatest = false
    @State private var latestJumps = 0
    @State private var copiedCount = 0
    @State private var copiedShown = false
    @State private var replyingTo: ThreadMessage?
    @State private var flashing: String?
    @State private var picking: RoundPicking?
    @State private var askingToDelete: ChatDeletionPick?
    @State private var deletedRounds: DeletedRounds?
    @State private var puttingBack = false
    @State private var backgroundOpen = false
    @State private var screenWidth: CGFloat = 0
    @State private var screenHeight: CGFloat = 1000
    @State private var olderSteps = 0
    @State private var showsWholeHistory = false
    @State private var userHasScrolled = false
    @State private var atLatest = false
    @State private var landedOnLatest = false
    @ScaledMetric(relativeTo: .body) private var minRowHeight: CGFloat = 40
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var transcriptPosition = ScrollPosition(edge: .bottom)
    #if os(iOS)
    @State private var transcriptJump: TranscriptJump?
    @State private var safari: SafariLink?
    @State private var viewing: FileViewerSession?
    @State private var lifted: LiftedMessage?
    #endif

    private let explainSpoken: ((ThreadMessage) -> AnyView)?
    private let fileChanges: ChatFileChanges?
    @State private var changing: MessageFile?

    public init(
        store: ChatStore,
        threadId: String,
        draft: String = "",
        openHerPage: (() -> Void)? = nil,
        explainSpoken: ((ThreadMessage) -> AnyView)? = nil,
        fileChanges: ChatFileChanges? = nil
    ) {
        self.store = store
        self.explainSpoken = explainSpoken
        self.fileChanges = fileChanges
        self.openHerPage = openHerPage
        self.threadId = threadId
        _draft = State(initialValue: draft)
    }

    private static let transcriptEnd = "transcript.end"
    static let landingSettle = Duration.milliseconds(600)

    public var body: some View {
        withFeed
    }

    private var layers: some View {
        ZStack {
            transcript
                .environment(\.chatAttachmentImage, { [store] ref in await store.attachmentImage(ref) })
                .environment(\.chatFileStatus, { [store] ref in store.fileStatus(ref) })
                .environment(\.chatPreparingProblem, { [store] messageId in store.preparingProblems[messageId].map { Self.describe($0) } })
                .environment(\.chatFilePreview, { [store] file in await store.previewCopy(of: file) })
                #if os(iOS)
                .environment(\.liftMessage, { lifted = $0 })
                #endif
            if showsEmptyFlower {
                EmptyChatFlower()
                    .transition(.opacity.animation(reduceMotion ? nil : .easeOut(duration: DesignTokens.Chat.emptyFadeSeconds)))
            }
            #if os(iOS)
            headerFade
            #endif
            chrome
                .ignoresSafeArea(.container, edges: .bottom)
            #if DEBUG
            E2ETimingProbe()
                .allowsHitTesting(false)
            #endif
            #if os(iOS)
            if let lifted {
                MessageLiftLayer(lifted: lifted) { self.lifted = nil }
                    .id(lifted.id)
                    .transition(.opacity)
            }
            #endif
        }
        #if os(iOS)
        .simultaneousGesture(TapGesture().onEnded { selecting = nil }, including: selecting == nil ? .subviews : .all)
        #endif
    }

    #if os(iOS)
    private var headerFade: some View {
        GeometryReader { proxy in
            let inset = proxy.safeAreaInsets.top
            let height = inset + DesignTokens.Chat.puckTop + puckSide / 2
            EdgeFade(.top, height: height, solid: 0)
                .offset(y: -inset)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
    #endif

    private var showsEmptyFlower: Bool {
        store.transcript(in: threadId).isEmpty
            && store.queuedMessages(in: threadId).isEmpty
            && !store.showsStreaming(in: threadId)
    }

    private var chrome: some View {
        VStack(spacing: 0) {
            if let picking {
                RoundPickHeader(count: picking.rounds.count) { stopPicking() }
                    .padding(.top, DesignTokens.Chat.puckTop)
            } else {
                header
            }
            Spacer(minLength: 0)
            if farFromLatest {
                JumpToLatestButton { latestJumps += 1 }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.horizontal, DesignTokens.Size.composerInsetX)
                    .padding(.bottom, DesignTokens.Chat.listMarkerGap)
                    .transition(reduceMotion ? .identity : .opacity)
            }
            if copiedShown {
                CopiedToast()
                    .padding(.bottom, DesignTokens.Chat.copiedToastLift)
                    .transition(reduceMotion ? .identity : .opacity)
            }
            if let picking {
                RoundPickBar(count: picking.rounds.count) { askToDelete(picking.rounds) }
                    .padding(.horizontal, DesignTokens.Size.composerInsetX)
                    .padding(.bottom, DesignTokens.Size.composerBottom)
                    .background(alignment: .bottom) { EdgeFade(.bottom, height: DesignTokens.Size.fadeComposer, solid: 0.4).ignoresSafeArea() }
            } else {
                writing
            }
        }
    }

    @ViewBuilder
    private var writing: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            if !attachments.isEmpty {
                AttachmentChips(attachments: attachments) { id in
                    attachments.removeAll { $0.id == id }
                }
                    .padding(.bottom, DesignTokens.Chat.listMarkerGap)
            }
            #endif
            if let held = store.held[threadId], !held.isEmpty {
                HeldActionsBar(entries: held, working: store.withdrawingHeld) { ids in
                    Task { await store.withdrawHeld(ids, in: threadId) }
                }
                .padding(.horizontal, DesignTokens.Size.composerInsetX)
                .padding(.bottom, DesignTokens.Chat.listMarkerGap)
                .transition(reduceMotion ? .identity : .opacity)
            }
            if let replyingTo {
                ReplyComposerBar(quote: quote(of: replyingTo)) { self.replyingTo = nil }
                    .padding(.horizontal, DesignTokens.Size.composerInsetX)
                    .padding(.bottom, DesignTokens.Chat.listMarkerGap)
                    .transition(reduceMotion ? .identity : .opacity)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { aboveComposerHeight = $0 }
        composer
            .padding(.horizontal, DesignTokens.Size.composerInsetX)
            .padding(.bottom, DesignTokens.Size.composerBottom)
            .background(alignment: .bottom) { EdgeFade(.bottom, height: DesignTokens.Size.fadeComposer, solid: 0.4).ignoresSafeArea() }
    }

    private var composer: some View {
        ChatInputBar(
            text: $draft,
            focused: $inputFocused,
            sending: store.isPreparing(in: threadId),
            answering: store.isAnswering(in: threadId),
            hasAttachments: !attachments.isEmpty,
            voice: voice != nil,
            dictating: dictating,
            offline: store.offlineShown,
            openAttach: attachAction,
            stop: stopAction,
            toggleDictation: toggleDictation,
            send: submit
        )
    }

    private var avatarMood: AvatarMood {
        .chat(
            line: store.latestProcessLine(in: threadId),
            offline: store.offlineShown,
            awaitingReply: store.awaitsReply(in: threadId),
            composing: inputFocused && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            ownerAwaited: ownerAwaited
        )
    }

    private var attachAction: (() -> Void)? {
        guard Self.attachAvailable, attachLimits != nil else { return nil }
        return {
            inputFocused = false
            attachOpen = true
        }
    }

    private var withLifecycle: some View {
        layers
            .environment(\.processOffline, store.offlineShown)
            .environment(\.writtenSoFar, { [store] itemId in store.written[itemId]?.text })
            .animation(.easeInOut(duration: 0.2), value: store.offlineShown)
            .alert(L.text("held.failed"), isPresented: Binding(get: { store.failedWithdraw }, set: { store.failedWithdraw = $0 })) {}
            .himawariScreenBackground()
            .task(id: threadId) {
                olderSteps = 0
                showsWholeHistory = false
                userHasScrolled = false
                landedOnLatest = false
                deletedRounds = nil
                picking = startsPicking.map { RoundPicking(rounds: $0) }
                MainThreadWatch.start()
                store.watch(threadId)
                await store.load(threadId)
                await store.refreshHeld(threadId)
            }
            .onDisappear {
                store.unwatch()
                deletedRounds = nil
                Task { await voice?.cancel() }
            }
            .onAppear {
                if attachments.isEmpty { attachments = startsWithAttachments }
                if opensAttachSheet, attachLimits != nil { attachOpen = true }
                if showsCopied { copiedShown = true }
                if let startsReplyTo { replyingTo = store.messages(in: threadId).first { $0.messageId == startsReplyTo } }
                if let opensSelectText, let message = store.messages(in: threadId).first(where: { $0.messageId == opensSelectText }) {
                    selecting = SelectableMessage(id: message.messageId, text: store.texts[message.contentRef] ?? "", fromAgent: message.role == .agent)
                }
            }
    }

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
            .sheet(isPresented: $attachOpen) { attachSheet }
            #endif
            .sheet(item: $askingToDelete) { deletionSheet($0) }
    }

    #if os(iOS)
    @ViewBuilder
    private var attachSheet: some View {
        if let attachLimits {
            AttachSheet(limits: attachLimits, chosen: attachments, readsPhotoLibrary: readsPhotoLibrary) { picked in
                let known = Set(attachments.map(\.id))
                let room = max(0, attachLimits.perMessage - attachments.count)
                let fresh = picked.filter { !known.contains($0.id) }
                attachments += fresh.prefix(room)
                if fresh.count > room { attachProblem = L.format("attach.problem.tooMany", attachLimits.perMessage) }
            } remove: { id in
                attachments.removeAll { $0.id == id }
            } failed: { failure in
                if case let .problem(problem) = failure { show(problem) } else { attachProblem = Self.describe(failure) }
            } close: {
                attachOpen = false
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
    #endif

    private var attachmentIds: [String] {
        attachments.map(\.id)
    }

    private var withFeed: some View {
        withAlerts
            .onChange(of: attachmentIds) { _, _ in
                sendRequestId = OutgoingMessage.newId()
            }
            .onChange(of: store.messages(in: threadId).count) { _, _ in
                picking?.keep(Set(store.messages(in: threadId).map(ChatRounds.id)))
            }
            .onChange(of: store.workingRun(in: threadId)?.runId) { _, _ in stopOnceTheRunAppears() }
            .onChange(of: store.isAnswering(in: threadId)) { _, _ in stopOnceTheRunAppears() }
            .task(id: copiedCount) {
                guard copiedCount > 0 else { return }
                try? await Task.sleep(for: .seconds(DesignTokens.Chat.copiedToastSeconds))
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { copiedShown = false }
            }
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
                    .presentationBackground(Color.hmBackground)
                }
            }
            #if os(iOS)
            .sheet(item: $shownSteps) { shown in
                RoundSheet(store: store, threadId: threadId, runId: shown.runId) { shownSteps = nil }
                    .onAppear { Haptics.shared.report(.sheetSettled) }
                    .presentationDetents([.medium, .large])
                    .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                    .presentationBackground(Color.hmBackground)
            }
            .fullScreenCover(item: $safari) { link in
                SafariView(url: link.url).ignoresSafeArea()
            }
            .fullScreenCover(item: $liveOpening) { opening in
                BrowserLiveView(opening: opening, connect: store.browserLiveConnect, handBack: browserHandBack)
            }
            .fileViewer($viewing)
            .environment(\.openURL, OpenURLAction { url in
                guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return .systemAction }
                safari = SafariLink(url: url)
                return .handled
            })
            #endif
            #if os(macOS)
            .sheet(item: $liveOpening) { opening in
                BrowserLiveView(opening: opening, connect: store.browserLiveConnect, handBack: browserHandBack)
            }
            #endif
            .environment(\.openBrowserLive, { opening in liveOpening = opening })
    }

    private func copyToPasteboard(_ text: String) {
        #if os(iOS)
        Pasteboard.copy(text)
        #endif
        withAnimation(reduceMotion ? nil : .easeIn(duration: 0.15)) { copiedShown = true }
        Haptics.shared.report(.copied)
        copiedCount += 1
    }

    private func menu(for message: ThreadMessage) -> MessageMenuActions? {
        guard message.role != .system, let raw = store.texts[message.contentRef] else { return nil }
        let fromAgent = message.role == .agent
        return MessageMenuActions(
            reply: { startReply(to: message) },
            copy: { copyToPasteboard(MessageCopy.text(raw, fromAgent: fromAgent)) },
            select: { selecting = SelectableMessage(id: message.messageId, text: raw, fromAgent: fromAgent) },
            why: explains(message) ? { shownWhy = ShownWhy(message: message, spoken: explainsSpoken(message)) } : nil,
            steps: stepsAction(for: message),
            delete: roundDeletion == nil ? nil : { askToDelete([ChatRounds.id(of: message)]) },
            sentAt: BubbleDates.date(message.committedAt)
        )
    }

    private func askToDelete(_ rounds: Set<String>) {
        inputFocused = false
        askingToDelete = ChatRoundPick(threadId: threadId, rounds: rounds, messages: store.messages(in: threadId)).map { .rounds($0) }
    }

    private func startPicking(_ pick: ChatRoundPick) {
        let chosen = Set(pick.messageIds)
        selecting = nil
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            picking = RoundPicking(rounds: Set(store.messages(in: threadId).filter { chosen.contains($0.messageId) }.map(ChatRounds.id)))
        }
    }

    private func chooseMore(than pick: ChatDeletionPick) -> (() -> Void)? {
        guard picking == nil, case .rounds(let rounds) = pick else { return nil }
        return { startPicking(rounds) }
    }

    private func stopPicking() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { picking = nil }
    }

    @ViewBuilder
    private func deletionSheet(_ pick: ChatDeletionPick) -> some View {
        if let roundDeletion {
            roundDeletion.sheet(pick, chooseMore(than: pick), { askingToDelete = nil }) { deleted in
                askingToDelete = nil
                stopPicking()
                deletedRounds = deleted
                Task { await store.load(threadId) }
            }
        }
    }

    private func putBack() {
        guard let roundDeletion, let deletedRounds, !puttingBack else { return }
        puttingBack = true
        Task {
            defer { puttingBack = false }
            do {
                try await roundDeletion.putBack(deletedRounds.pick.id)
                await store.load(threadId)
            } catch {
                attachProblem = L.text("chat.deleted.putBackFailed")
            }
        }
    }

    private func stepsAction(for message: ThreadMessage) -> (() -> Void)? {
        guard finishedSteps(of: message) != nil, let runId = message.runId else { return nil }
        return { shownSteps = ShownSteps(id: message.messageId, runId: runId) }
    }

    private func finishedSteps(of message: ThreadMessage) -> [ProcessStep]? {
        guard message.role == .agent, let runId = message.runId else { return nil }
        return store.processLine(for: runId, in: threadId)?.finishedSteps
    }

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

    private func startReply(to message: ThreadMessage) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { replyingTo = message }
        inputFocused = true
    }

    private func quote(of message: ThreadMessage) -> BubbleQuote {
        BubbleQuote(
            targetId: message.messageId,
            fromAgent: message.role == .agent,
            line: MessageReply.quoteLine(store.texts[message.contentRef] ?? "")
        )
    }

    private func quote(inside raw: String?) -> BubbleQuote? {
        guard let raw, let target = MessageReply.split(raw).replyTo else { return nil }
        guard let original = store.messages(in: threadId).first(where: { $0.messageId == target }),
              original.role != .system,
              store.texts[original.contentRef] != nil
        else { return .missing() }
        return quote(of: original)
    }

    private func codeMenu(for message: ThreadMessage) -> (String) -> MessageMenuActions? {
        let whole = menu(for: message)
        return { code in
            guard let whole else { return nil }
            return MessageMenuActions(reply: whole.reply, copy: { copyToPasteboard(code) }, select: whole.select, why: whole.why, steps: whole.steps, delete: whole.delete)
        }
    }

    #if os(iOS)
    private static let attachAvailable = true
    #else
    private static let attachAvailable = false
    #endif

    private var header: some View {
        ZStack(alignment: .top) {
            VStack(spacing: DesignTokens.Chat.puckBannerGap) {
                ChatPuck(mood: avatarMood, open: openHerPage)
                    .background { CircleHalo(inner: puckSide / 2, outer: puckSide / 2 + DesignTokens.Chat.puckContentGap) }
                if store.offlineShown {
                    ConnectionCapsule.reconnecting
                        .transition(reduceMotion ? .identity : .opacity)
                }
                if let work = shownBackgroundWork {
                    BackgroundWorkCapsule(work: work) { backgroundOpen = true }
                        .transition(reduceMotion ? .identity : .opacity)
                }
            }
        }
        .padding(.top, DesignTokens.Chat.puckTop)
        .frame(maxWidth: .infinity)
        .sheet(isPresented: $backgroundOpen) {
            BackgroundWorkSheet(store: store, threadId: threadId) { backgroundOpen = false }
                .presentationDetents([.medium, .large])
                .presentationCornerRadius(DesignTokens.Radius.sheetTop)
                .presentationBackground(Color.hmBackground)
        }
    }

    private var headerHeight: CGFloat {
        DesignTokens.Chat.puckTop + puckSide
            + (store.offlineShown ? DesignTokens.Chat.puckBannerGap + DesignTokens.Avatar.backgroundPillHeight : 0)
            + (shownBackgroundWork == nil ? 0 : DesignTokens.Chat.puckBannerGap + DesignTokens.Avatar.backgroundPillHeight)
    }

    private var shownBackgroundWork: BackgroundWork? {
        guard let work = store.backgroundWork, work.showsEntry else { return nil }
        return work
    }

    #if os(iOS)
    private var transcript: some View {
        let allRows = chatRows
        let window = transcriptWindow
        let rows = Array(window.shown(allRows))
        MainThreadWatch.setContext("rows=\(rows.count)/\(allRows.count)")
        let placed = BubbleLayout.place(rows.map(\.entry))
        let answered = ChatRow.answeredOptions(in: allRows)
        let actions = rowActions(jump: { jumpInCollection(to: $0, shown: rows) })
        let marks = RoundMark.marks(in: rows, picking: picking)
        let models = rows.map { model(of: $0, placed: placed[$0.id] ?? ChatRow.lone, answered: answered, mark: marks[$0.id]) }
        let hidesOlder = window.hidesRows(of: allRows.count)
        return TranscriptCollection(
            threadId: threadId,
            models: models,
            actions: actions,
            topInset: headerHeight + DesignTokens.Chat.puckContentGap,
            bottomInset: 110 + aboveComposerHeight,
            timeReveal: timeReveal,
            jump: transcriptJump,
            latestJumps: latestJumps,
            reduceMotion: reduceMotion,
            farFromLatest: { far in withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { farFromLatest = far } },
            nearTop: { if hidesOlder { olderSteps += 1 } },
            userScrolled: { userHasScrolled = true },
            scrollsToTopAfter: scrollToTopAfter
        )
        .environment(\.timeRevealWidth, timeRevealWidth)
        .ignoresSafeArea(.container)
        .gesture(TimeRevealGesture(reveal: timeReveal, width: timeRevealWidth, reduceMotion: reduceMotion))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screenWidth = $0 }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { screenHeight = $0 }
        .onChange(of: latestJumps) { _, _ in
            olderSteps = 0
            showsWholeHistory = false
        }
        .onChange(of: store.revealRequest) { _, request in
            if let request { reveal(request) { jumpInCollection(to: $0, shown: Array(transcriptWindow.shown(chatRows))) } }
        }
        .onAppear {
            if let request = store.pendingReveal { reveal(request) { jumpInCollection(to: $0, shown: Array(transcriptWindow.shown(chatRows))) } }
        }
    }

    private var whyJump: ((String) -> Void)? {
        { id in
            shownWhy = nil
            jumpInCollection(to: id, shown: Array(transcriptWindow.shown(chatRows)))
        }
    }

    private func jumpInCollection(to messageId: String, shown: [ChatRow]) {
        let target = TranscriptItem.id(ofMessage: messageId)
        if !shown.contains(where: { $0.id == target }) { showsWholeHistory = true }
        transcriptJump = TranscriptJump(rowId: target, nonce: (transcriptJump?.nonce ?? 0) + 1)
        flash(messageId)
    }
    #else
    private var transcript: some View {
        ScrollViewReader { proxy in
            transcriptScroll(jump: { target in jump(to: target, with: proxy) })
                .task {
                    guard let scrollToTopAfter else { return }
                    try? await Task.sleep(for: .seconds(scrollToTopAfter))
                    guard let first = transcriptWindow.shown(chatRows).first else { return }
                    withAnimation(.easeInOut(duration: 3)) { proxy.scrollTo(first.id, anchor: .top) }
                }
                .onChange(of: store.revealRequest) { _, request in
                    if let request { reveal(request) { jump(to: $0, with: proxy) } }
                }
                .onAppear {
                    if let request = store.pendingReveal { reveal(request) { jump(to: $0, with: proxy) } }
                }
                .onChange(of: latestJumps) { _, _ in
                    let collapses = olderSteps > 0 || showsWholeHistory
                    olderSteps = 0
                    showsWholeHistory = false
                    Task {
                        for delay in collapses ? [80, 400, 1000] : [0] {
                            if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) { proxy.scrollTo(Self.transcriptEnd, anchor: .bottom) }
                        }
                    }
                }
        }
    }
    #endif

    private var transcriptWindow: TranscriptWindow {
        var window = TranscriptWindow(screenHeight: screenHeight, minRowHeight: minRowHeight)
        window.steps = olderSteps
        window.showsAll = showsWholeHistory
        return window
    }

    #if os(macOS)
    private var whyJump: ((String) -> Void)? { nil }

    private func jump(to messageId: String, with proxy: ScrollViewProxy) {
        let target = TranscriptItem.id(ofMessage: messageId)
        if !transcriptWindow.shown(chatRows).contains(where: { $0.id == target }) {
            showsWholeHistory = true
            Task {
                try? await Task.sleep(for: .milliseconds(80))
                scrollTo(messageId, with: proxy)
            }
            return
        }
        scrollTo(messageId, with: proxy)
    }

    private func scrollTo(_ messageId: String, with proxy: ScrollViewProxy) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
            proxy.scrollTo(TranscriptItem.id(ofMessage: messageId), anchor: .center)
        }
        flash(messageId)
    }
    #endif

    private func reveal(_ request: MessageReveal, jump: (String) -> Void) {
        guard request.threadId == threadId else { return }
        jump(request.messageId)
        store.revealShown(request)
    }

    private func flash(_ messageId: String) {
        flashing = messageId
        Task {
            try? await Task.sleep(for: .seconds(DesignTokens.Chat.replyFlashSeconds))
            if flashing == messageId {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) { flashing = nil }
            }
        }
    }

    #if os(macOS)
    private func transcriptScroll(jump: @escaping (String) -> Void) -> some View {
        let allRows = chatRows
        let window = transcriptWindow
        let rows = Array(window.shown(allRows))
        MainThreadWatch.setContext("rows=\(rows.count)/\(allRows.count)")
        let placed = BubbleLayout.place(rows.map(\.entry))
        let answered = ChatRow.answeredOptions(in: allRows)
        let actions = rowActions(jump: jump)
        let marks = RoundMark.marks(in: rows, picking: picking)
        return ScrollView {
            VStack(spacing: 0) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in
                        ChatRowView(model: model(of: row, placed: placed[row.id] ?? ChatRow.lone, answered: answered, mark: marks[row.id]), actions: actions)
                            .equatable()
                    }
                }
                .padding(.horizontal, DesignTokens.Chat.bubbleEdge)
                .padding(.top, headerHeight + DesignTokens.Chat.puckContentGap)
                .padding(.bottom, 110 + aboveComposerHeight)
                Color.clear
                    .frame(height: .zero)
                    .id(Self.transcriptEnd)
            }
        }
        .scrollEdgeEffectStyle(.soft, for: .top)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screenWidth = $0 }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { screenHeight = $0 }
        .onScrollGeometryChange(for: NearTop.self) { geometry in
            NearTop(isNear: geometry.visibleRect.minY < geometry.containerSize.height, contentHeight: geometry.contentSize.height)
        } action: { _, top in
            if userHasScrolled, top.isNear, window.hidesRows(of: allRows.count) { olderSteps += 1 }
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentSize.height - geometry.visibleRect.maxY > geometry.containerSize.height
        } action: { _, far in
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { farFromLatest = far }
        }
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            max(0, (geometry.contentSize.height - geometry.visibleRect.maxY).rounded())
        } action: { _, gap in
            if atLatest != (gap <= 1) { atLatest = gap <= 1 }
            if !atLatest, !userHasScrolled, !landedOnLatest { transcriptPosition.scrollTo(edge: .bottom) }
        }
        .task(id: atLatest && !allRows.isEmpty) {
            guard atLatest, !allRows.isEmpty, !landedOnLatest else { return }
            try? await Task.sleep(for: Self.landingSettle)
            if !Task.isCancelled { landedOnLatest = true }
        }
        .scrollPosition($transcriptPosition)
        .onScrollPhaseChange { _, phase in
            if phase == .interacting || phase == .decelerating { userHasScrolled = true }
        }
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .scrollIndicators(.hidden)
    }

    private struct NearTop: Equatable {
        let isNear: Bool
        let contentHeight: CGFloat
    }
    #endif

    private var chatRows: [ChatRow] {
        var rows: [ChatRow] = []
        for item in store.transcript(in: threadId) {
            switch item {
            case let .message(message):
                rows.append(.message(message))
            case let .process(runId):
                if let line = store.processLine(for: runId, in: threadId), line.showsInTranscript, !(line == .answering && store.streamingVisibleRuns[threadId] == runId) {
                    rows.append(.process(runId: runId, line: line, failed: store.run(runId, in: threadId)?.status == "failed", since: line.isInProgress ? ProcessLine.startedAt(records: store.executions[runId] ?? []) : nil, resendable: line.offersRetry && store.resendableText(forRun: runId, in: threadId) != nil))
                }
            }
        }
        rows = ChatRow.placingApprovals(in: rows, runs: approvalRuns.filter { store.run($0, in: threadId) != nil })
        var shown = Set(rows.map(\.id))
        for message in store.acceptedMessages(in: threadId) where shown.insert(TranscriptItem.id(ofMessage: message.messageId)).inserted {
            rows.append(.sent(message))
        }
        if store.awaitsReply(in: threadId) { rows.append(.awaiting) }
        if store.showsStreaming(in: threadId) { rows.append(.streaming) }
        for item in store.queuedMessages(in: threadId) where shown.insert(TranscriptItem.id(ofMessage: item.id)).inserted {
            rows.append(.queued(item))
        }
        if let deletedRounds, deletedRounds.isGone(from: store.messages(in: threadId)) {
            rows = ChatRow.placing(deletedRounds, in: rows)
        }
        return rows
    }

    private var rowWidth: CGFloat {
        picking == nil ? screenWidth : screenWidth - RoundMarkedRow<EmptyView>.column
    }

    private var herWidth: CGFloat {
        screenWidth > 0 ? rowWidth - 2 * DesignTokens.Chat.bubbleEdge : .infinity
    }

    private var ownerWidth: CGFloat {
        screenWidth > 0 ? rowWidth * DesignTokens.Chat.bubbleOwnerShare : DesignTokens.Size.bubbleMaxWidth
    }

    private func model(of row: ChatRow, placed: BubblePlacement, answered: Set<String>, mark: RoundMark?) -> ChatRowModel {
        var text: String?
        var quote: BubbleQuote?
        var flashes = false
        var hasSteps = false
        switch row {
        case let .message(message):
            text = store.texts[message.contentRef]
            hasSteps = finishedSteps(of: message) != nil
            if message.role == .owner, message.chosenFrom == nil { quote = self.quote(inside: text) }
            flashes = flashing == message.messageId
        case let .queued(item):
            quote = self.quote(inside: item.message.text)
        case let .sent(message):
            quote = self.quote(inside: message.text)
        default:
            break
        }
        return ChatRowModel(row: row, text: text, quote: quote, placement: placed, herWidth: herWidth, ownerWidth: ownerWidth, flashing: flashes, online: store.connection == .online, hasSteps: hasSteps, optionsAnswered: row.messageId.map(answered.contains) ?? false, selecting: row.messageId != nil && row.messageId == selecting?.id, mark: mark, puttingBack: puttingBack)
    }

    private func rowActions(jump: @escaping (String) -> Void) -> ChatRowActions {
        ChatRowActions(
            menu: { menu(for: $0) },
            codeMenu: { codeMenu(for: $0) },
            copyCode: copyCode,
            choose: { choose(for: $0) },
            jump: jump,
            retry: { id in Task { await store.retry(id) } },
            resend: { [store, threadId] runId in Task { await store.resend(run: runId, in: threadId) } },
            discard: { id in Task { await store.discard(id) } },
            showExecution: { [store, threadId] runId in await store.showExecution(runId, in: threadId) },
            openFile: { openFile($0, in: $1) },
            fileChanges: fileChanges.map { changes in changes.counts },
            openFileChanges: fileChanges == nil ? nil : { changing = $0 },
            openApprovals: openHerPage,
            approvalCard: approvalCard.map { make in { runId in make(runId) { openHerPage?() } } },
            browserPreview: { [store, threadId] runId, browser in
                AnyView(BrowserLivePreview(opening: BrowserLiveOpening(threadId: threadId, runId: runId, browser: browser, takeOver: false), connect: store.browserLiveConnect) {
                    liveOpening = BrowserLiveOpening(threadId: threadId, runId: runId, browser: browser, takeOver: false, waitsForBrowser: true)
                })
            },
            openSteps: { runId in shownSteps = ShownSteps(id: runId, runId: runId) },
            streamingBubble: { [store, threadId] width in AnyView(StreamingBubble(store: store, threadId: threadId, maxWidth: width)) },
            endSelect: { selecting = nil },
            pick: { picking?.toggle($0) },
            putBack: putBack
        )
    }

    private func openFile(_ file: MessageFile, in group: [MessageFile]) {
        #if os(iOS)
        let items = group.map { member in
            FileViewerItem(id: member.fileId, name: member.name, mediaType: member.mediaType, sizeBytes: member.sizeBytes, ownerKind: member.kind) { [store] in
                try await store.openCopy(of: member)
            }
        }
        viewing = FileViewerSession(items: items, startIndex: group.firstIndex(of: file) ?? 0)
        #elseif os(macOS)
        Task {
            do {
                NSWorkspace.shared.open(try await store.openCopy(of: file))
            } catch {
                attachProblem = L.text("chat.file.openFailed")
            }
        }
        #endif
    }

    private func copyCode(_ code: String) {
        #if os(iOS)
        Pasteboard.copy(code)
        #endif
    }

    private func choose(for message: ThreadMessage) -> (@MainActor (MessageOptions.Item) async throws -> Void)? {
        guard chooseOption != nil || launchOption != nil || roundDeletion != nil else { return nil }
        let threadId = threadId
        let chooseOption = chooseOption
        let launchOption = launchOption
        return { item in
            if let offered = item.chatDeletion {
                inputFocused = false
                askingToDelete = .offered(OfferedDeletionPick(offered: offered, under: message))
            } else if let launch = item.launch {
                try await launchOption?(launch)
            } else {
                try await chooseOption?(threadId, message, item)
            }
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
            deliver(draft, clearDraft: true)
            return
        }
        dictating = false
        let shown = draft
        draft = ""
        Task {
            let text = await dictation.submit(draft: shown) { await voice.finish() }
            deliver(text, clearDraft: true)
        }
    }

    private func deliver(_ text: String, clearDraft: Bool, messageId: String = OutgoingMessage.newId()) {
        let carried = attachments
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !carried.isEmpty, !store.isPreparing(in: threadId) else { return }
        Haptics.shared.report(.messageSent)
        let written = text
        let replying = replyingTo
        let replyTo = clearDraft ? replyingTo?.messageId : nil
        if clearDraft { replyingTo = nil }
        let text = MessageReply.compose(replyingTo: replyTo, text: text)
        if clearDraft { draft = "" }
        latestJumps += 1
        if carried.isEmpty {
            Task { await store.send(text, in: threadId, messageId: messageId) }
            return
        }
        let requestId = sendRequestId
        sendRequestId = OutgoingMessage.newId()
        attachments.removeAll { item in carried.contains { $0.id == item.id } }
        Task {
            do {
                try await store.send(text, attachments: carried, requestId: requestId, in: threadId, messageId: messageId)
            } catch {
                attachments = carried + attachments.filter { item in !carried.contains { $0.id == item.id } }
                if clearDraft, draft.isEmpty {
                    draft = written
                    if replyingTo == nil { replyingTo = replying }
                }
                if let problem = error as? ChatAttachmentProblem { show(problem) }
            }
        }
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

    #if os(iOS)
    static func describe(_ failure: AttachFailure) -> String {
        switch failure {
        case .noLocation: L.text("attach.problem.location")
        case let .problem(problem): describe(problem)
        case .unreadable: L.text("attach.problem.unreadable")
        case .imagesUnsupported: L.text("attach.problem.images")
        }
    }
    #endif

    private func toggleDictation() {
        guard let voice else { return }
        if dictating {
            stopDictation()
            return
        }
        dictating = true
        dictation.begin(draft: draft)
        Task {
            do {
                try await voice.start { text in
                    if let shown = dictation.live(text) { draft = shown }
                }
            } catch {
                dictating = false
            }
        }
    }

    private func stopDictation() {
        guard let voice, dictating else { return }
        dictating = false
        Task {
            if let said = await dictation.stop(finish: { await voice.finish() }) { draft = said }
        }
    }
}

struct ChatRowModel: Equatable {
    let row: ChatRow
    let text: String?
    let quote: BubbleQuote?
    var placement: BubblePlacement
    let herWidth: CGFloat
    let ownerWidth: CGFloat
    let flashing: Bool
    let online: Bool
    let hasSteps: Bool
    var optionsAnswered = false
    var selecting = false
    var mark: RoundMark? = nil
    var puttingBack = false
}

struct ChatRowActions {
    let menu: (ThreadMessage) -> MessageMenuActions?
    let codeMenu: (ThreadMessage) -> (String) -> MessageMenuActions?
    let copyCode: (String) -> Void
    let choose: (ThreadMessage) -> (@MainActor (MessageOptions.Item) async throws -> Void)?
    let jump: (String) -> Void
    let retry: (String) -> Void
    let resend: (String) -> Void
    let discard: (String) -> Void
    let showExecution: (String) async -> Void
    let openFile: (_ file: MessageFile, _ group: [MessageFile]) -> Void
    let fileChanges: (@MainActor (MessageFile) async -> FileChangeCounts?)?
    let openFileChanges: ((MessageFile) -> Void)?
    let openApprovals: (() -> Void)?
    let approvalCard: ((String) -> AnyView)?
    let browserPreview: ((String, BrowserProfile) -> AnyView)?
    let openSteps: (String) -> Void
    let streamingBubble: (CGFloat) -> AnyView
    let endSelect: () -> Void
    let pick: (String) -> Void
    let putBack: () -> Void
}

struct ChatRowView: View, @MainActor Equatable {
    let model: ChatRowModel
    let actions: ChatRowActions
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static func == (lhs: ChatRowView, rhs: ChatRowView) -> Bool {
        lhs.model == rhs.model
    }

    var body: some View {
        VStack(spacing: 0) {
            if let time = model.placement.timeAbove {
                BubbleTimeLine(date: time)
            }
            if let mark = model.mark {
                RoundMarkedRow(mark: mark, pick: actions.pick) { content }
            } else {
                content
            }
        }
        .padding(.top, Self.gap(model.placement.gapAbove))
    }

    private static func gap(_ gap: BubbleGap) -> CGFloat {
        switch gap {
        case .none: 0
        case .inGroup: DesignTokens.Chat.bubbleGroupGap
        case .newSpeaker: DesignTokens.Chat.bubbleSpeakerGap
        case .aroundStep: DesignTokens.Chat.bubbleStepGap
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.row {
        case let .message(message):
            messageRow(message)
                .background {
                    RoundedRectangle(cornerRadius: DesignTokens.Chat.bubbleRadius, style: .continuous)
                        .fill(Color.hmReplyBar.opacity(model.flashing ? DesignTokens.Chat.replyFlashOpacity : 0))
                        .padding(-DesignTokens.Chat.replyQuoteGap)
                }
                .task(id: message.messageId) {
                    if message.role == .agent, let runId = message.runId { await actions.showExecution(runId) }
                }
        case let .process(runId, line, failed, since, resendable):
            if resendable {
                VStack(alignment: .leading, spacing: DesignTokens.ProcessRow.gap) {
                    processRow(runId: runId, line: line, failed: failed, since: since)
                    Button(L.text("process.retry")) { actions.resend(runId) }
                        .buttonStyle(.bordered)
                        .tint(Color.hmText)
                        .accessibilityIdentifier("process.retry")
                }
            } else {
                processRow(runId: runId, line: line, failed: failed, since: since)
            }
        case let .sent(message):
            OwnerBubble(text: message.text, quote: model.quote, maxWidth: model.ownerWidth)
        case .awaiting:
            ProcessRowView(line: .preparing, failed: false)
        case let .deleted(rounds):
            DeletedRoundsLine(rounds: rounds, working: model.puttingBack, putBack: actions.putBack)
        case let .approvals(runId):
            if let card = actions.approvalCard {
                card(runId)
            }
        case .streaming:
            actions.streamingBubble(model.herWidth)
        case let .queued(item):
            QueuedMessageRow(item: item, online: model.online, quote: model.quote, maxWidth: model.ownerWidth) {
                actions.retry(item.id)
            } discard: {
                actions.discard(item.id)
            }
        }
    }

    private func liveBrowser(_ line: ProcessLine) -> BrowserProfile? {
        switch line {
        case let .working(current, _): current.phase == .started ? current.browser : nil
        case let .waiting(step): step.browser
        default: nil
        }
    }

    @ViewBuilder
    private func withPreview(runId: String, line: ProcessLine, @ViewBuilder _ row: () -> some View) -> some View {
        if let browser = liveBrowser(line), let preview = actions.browserPreview {
            HStack(spacing: DesignTokens.ProcessRow.gap) {
                row()
                preview(runId, browser)
            }
        } else {
            row()
        }
    }

    @ViewBuilder
    private func processRow(runId: String, line: ProcessLine, failed: Bool, since: Date?) -> some View {
        if case .waiting = line, let card = actions.approvalCard {
            VStack(alignment: .leading, spacing: 12) {
                withPreview(runId: runId, line: line) { ProcessRowView(line: line, failed: failed) }
                card(runId)
            }
            .task(id: runId) { await actions.showExecution(runId) }
        } else if case .waiting = line, let open = actions.openApprovals {
            Button(action: open) {
                ProcessRowView(line: line, failed: failed)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.bordered)
            .task(id: runId) { await actions.showExecution(runId) }
        } else {
            withPreview(runId: runId, line: line) {
                ProcessRowView(line: line, failed: failed, since: since, openSteps: { actions.openSteps(runId) })
            }
            .task(id: runId) { await actions.showExecution(runId) }
        }
    }

    @ViewBuilder
    private func messageRow(_ message: ThreadMessage) -> some View {
        let text = model.text ?? ""
        switch message.role {
        case .agent:
            VStack(alignment: .leading, spacing: DesignTokens.Options.afterMessage) {
                HerBubble(text: text, failed: message.status == .failed, maxWidth: model.herWidth, copyCode: actions.copyCode, codeMenu: actions.codeMenu(message), menu: actions.menu(message), selecting: model.selecting, endSelect: actions.endSelect, sentAt: BubbleDates.date(message.committedAt))
                if !message.files.isEmpty {
                    MessageFilesView(files: message.files, open: actions.openFile, changes: actions.fileChanges, openChanges: actions.openFileChanges)
                        .frame(maxWidth: model.herWidth, alignment: .leading)
                }
                ForEach(message.memoryNotices) { notice in
                    MemoryNoticeLine(notice: notice)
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
            OwnerBubble(text: text, quote: model.quote, jump: actions.jump, maxWidth: model.ownerWidth, menu: actions.menu(message), selecting: model.selecting, endSelect: actions.endSelect, sentAt: BubbleDates.date(message.committedAt))
        case .system:
            Text(text)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

enum ChatRow: Identifiable, Equatable {
    case message(ThreadMessage)
    case process(runId: String, line: ProcessLine, failed: Bool, since: Date?, resendable: Bool)
    case streaming
    case queued(OutboxItem)
    case sent(OutgoingMessage)
    case awaiting
    case approvals(runId: String)
    case deleted(Int)

    static let lone = BubblePlacement(timeAbove: nil, gapAbove: .newSpeaker)

    static func placingApprovals(in rows: [ChatRow], runs: Set<String>) -> [ChatRow] {
        var placed = rows
        for runId in runs.sorted() {
            if placed.contains(where: { if case let .process(id, .waiting(_), _, _, _) = $0 { id == runId } else { false } }) { continue }
            let last = placed.lastIndex { row in
                switch row {
                case let .message(message): message.role == .agent && message.runId == runId
                case let .process(id, _, _, _, _): id == runId
                default: false
                }
            }
            placed.insert(.approvals(runId: runId), at: last.map { $0 + 1 } ?? placed.endIndex)
        }
        return placed
    }

    var messageId: String? {
        if case let .message(message) = self { message.messageId } else { nil }
    }

    static func answeredOptions(in rows: [ChatRow]) -> Set<String> {
        var answered: Set<String> = []
        var ownerSpokeLater = false
        for row in rows.reversed() {
            switch row {
            case let .message(message) where message.role == .owner:
                ownerSpokeLater = true
            case .sent, .queued:
                ownerSpokeLater = true
            case let .message(message) where message.role == .agent:
                guard let options = message.options else { continue }
                if ownerSpokeLater || options.items.contains(where: { !$0.isOpen }) {
                    answered.insert(message.messageId)
                }
            default:
                continue
            }
        }
        return answered
    }

    var id: String {
        switch self {
        case let .message(message): TranscriptItem.id(ofMessage: message.messageId)
        case let .process(runId, _, _, _, _): "process:\(runId)"
        case .streaming: "streaming"
        case let .queued(item): TranscriptItem.id(ofMessage: item.id)
        case let .sent(message): TranscriptItem.id(ofMessage: message.messageId)
        case .awaiting: "awaiting"
        case let .approvals(runId): "approvals:\(runId)"
        case .deleted: "deleted"
        }
    }

    var entry: BubbleEntry {
        switch self {
        case let .message(message):
            let speaker: BubbleSpeaker = switch message.role {
            case .agent: .her
            case .owner: .owner
            case .system: .other
            }
            return BubbleEntry(id: id, speaker: speaker, at: BubbleDates.date(message.committedAt))
        case .process, .awaiting, .approvals, .deleted:
            return .step(id: id)
        case .streaming:
            return BubbleEntry(id: id, speaker: .her, at: nil)
        case let .queued(item):
            return BubbleEntry(id: id, speaker: .owner, at: item.message.createdAt)
        case let .sent(message):
            return BubbleEntry(id: id, speaker: .owner, at: message.createdAt)
        }
    }
}

struct StreamingBubble: View {
    let store: ChatStore
    let threadId: String
    let maxWidth: CGFloat

    var body: some View {
        let text = store.streamingText(in: threadId) ?? ""
        HerBubble(text: text, streaming: true, maxWidth: maxWidth)
            #if DEBUG
            .onAppear { E2ETiming.shared.streamed(text) }
            .onChange(of: text) { _, new in E2ETiming.shared.streamed(new) }
            #endif
    }
}

struct HerBubble: View {
    let text: String
    var streaming = false
    var failed = false
    let maxWidth: CGFloat
    var copyCode: (String) -> Void = { _ in }
    var codeMenu: (String) -> MessageMenuActions? = { _ in nil }
    var menu: MessageMenuActions?
    var selecting = false
    var endSelect: () -> Void = {}
    var sentAt: Date?
    #if os(iOS)
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    #endif

    var body: some View {
        content
            .frame(maxWidth: maxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .sentTime(sentAt)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(L.text("chat.bubble.her")))
    }

    @ViewBuilder
    private var content: some View {
        #if os(iOS)
        if selecting {
            AnswerSelectionView(text: text, muted: failed, width: AnswerStyle.contentWidth(herWidth: maxWidth, dynamicType: dynamicTypeSize), end: endSelect)
                .bubble(.her)
        } else {
            answer
        }
        #else
        answer
        #endif
    }

    private var answer: some View {
        #if os(iOS)
        let width = AnswerStyle.contentWidth(herWidth: maxWidth, dynamicType: dynamicTypeSize)
        return AnswerBody(text: text, streaming: streaming, muted: failed, width: width, copyCode: copyCode, codeMenu: codeMenu)
            .bubble(.her, menu: menu, lifted: AnyView(AnswerBody(text: text, muted: failed, width: width)))
        #else
        AnswerText(text: text, streaming: streaming, muted: failed, copyCode: copyCode)
            .bubble(.her, menu: menu)
        #endif
    }
}

struct OwnerBubble: View {
    let text: String
    var quote: BubbleQuote?
    var jump: (String) -> Void = { _ in }
    var maxWidth: CGFloat = DesignTokens.Size.bubbleMaxWidth
    var menu: MessageMenuActions?
    var selecting = false
    var endSelect: () -> Void = {}
    var sentAt: Date?

    var body: some View {
        let shown = MessageAttachments.shown(text)
        VStack(alignment: .trailing, spacing: DesignTokens.Chat.listGap) {
            let pictures = shown.attachments.filter { $0.kind == .image && !$0.ref.isEmpty }
            if !pictures.isEmpty {
                HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                    ForEach(Array(pictures.enumerated()), id: \.offset) { _, picture in
                        AttachmentThumbnail(attachment: picture, side: pictures.count == 1 ? maxWidth * 0.7 : maxWidth * 0.5 - DesignTokens.Chat.listMarkerGap)
                    }
                }
            }
            ForEach(Array(MessageAttachments.places(text).enumerated()), id: \.offset) { _, place in
                PlaceCard(place: place, width: maxWidth * DesignTokens.Chat.placeCardShare)
            }
            ForEach(Array(shown.attachments.filter { !($0.kind == .image && !$0.ref.isEmpty) }.enumerated()), id: \.offset) { _, attachment in
                SentFileCard(attachment: attachment)
            }
            if quote != nil || !shown.text.isEmpty {
                words(shown.text, lifted: false)
                    .bubble(.owner, menu: selecting ? nil : menu, lifted: AnyView(words(shown.text, lifted: true)))
                    .frame(maxWidth: maxWidth, alignment: .trailing)
            }
        }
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
                if let target = quote.targetId, !lifted {
                    Button { jump(target) } label: { ReplyQuoteView(quote: quote, lines: 2, onInk: true) }
                        .buttonStyle(.pressable)
                        .padding(.bottom, DesignTokens.Chat.listGap)
                } else {
                    ReplyQuoteView(quote: quote, lines: 2, onInk: true)
                        .padding(.bottom, DesignTokens.Chat.listGap)
                }
            }
            if !shown.isEmpty {
                if lifted {
                    Text(shown).hmType(DesignTokens.TypeScale.bubble)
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
        if selecting {
            SelectableTextView(attributed: SelectableText.owner(shown, color: .hmOnBubbleOwner), end: endSelect)
        } else {
            Text(shown).hmType(DesignTokens.TypeScale.bubble)
        }
        #else
        Text(shown)
            .hmType(DesignTokens.TypeScale.bubble)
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

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            OwnerBubble(text: item.message.text, quote: quote, maxWidth: maxWidth)
            Group {
                switch item.state {
                case .failed:
                    HStack(spacing: 12) {
                        Text(preparingProblem?(item.id) ?? L.text("chat.queued.failed"))
                            .foregroundStyle(Color.hmDanger)
                        Button(L.text("chat.queued.retry"), action: retry)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.hmText)
                        Button(L.text("chat.queued.discard"), action: discard)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.hmText)
                    }
                case .waiting where !online || item.attempts > 0:
                    HStack(spacing: 12) {
                        Text(L.text("chat.queued.offline"))
                            .foregroundStyle(Color.hmDanger)
                        Button(action: retry) {
                            Text(L.text("chat.queued.retryNow"))
                                .fontWeight(.semibold)
                                .foregroundStyle(Color.hmText)
                                .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                                .contentShape(Rectangle())
                        }
                    }
                case .waiting, .sending:
                    Text(L.text("chat.queued.sending"))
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
}
