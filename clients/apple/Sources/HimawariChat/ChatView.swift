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
    private let close: (() -> Void)?
    private let openHerPage: (() -> Void)?
    private let threadId: String
    @State private var draft = ""
    @State private var uploading = false
    @State private var uploadTask: Task<Void, Never>?
    @FocusState private var inputFocused: Bool
    @Environment(\.transcriptScrollsToTopAfter) private var scrollToTopAfter
    @Environment(\.chatVoice) private var voice
    @Environment(\.chatOpensAttachSheet) private var opensAttachSheet
    @Environment(\.chatReadsPhotoLibrary) private var readsPhotoLibrary
    @Environment(\.chatOpensSelectText) private var opensSelectText
    @Environment(\.chatShowsCopied) private var showsCopied
    @Environment(\.chatStartsReplyTo) private var startsReplyTo
    @Environment(\.chatAttachLimits) private var attachLimits
    @Environment(\.chatStopRun) private var stopRun
    @Environment(\.chatChooseOption) private var chooseOption
    @Environment(\.chatLaunchOption) private var launchOption
    @State private var explained: Set<String> = []
    @Environment(\.chatOwnerAwaited) private var ownerAwaited
    @Environment(\.chatApprovalCard) private var approvalCard
    @State private var stopping = false
    @State private var attachments: [ChatAttachment] = []
    @State private var attachOpen = false
    @State private var aboveComposerHeight: CGFloat = 0
    @State private var attachProblem: String?
    @State private var uploadFailed = false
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
    #endif

    private let explainSpoken: ((ThreadMessage) -> AnyView)?

    public init(
        store: ChatStore,
        threadId: String,
        draft: String = "",
        openHerPage: (() -> Void)? = nil,
        close: (() -> Void)? = nil,
        explainSpoken: ((ThreadMessage) -> AnyView)? = nil
    ) {
        self.store = store
        self.close = close
        self.explainSpoken = explainSpoken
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
                .environment(\.chatFilePreview, { [store] file in await store.previewCopy(of: file) })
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
        }
        #if os(iOS)
        .simultaneousGesture(TapGesture().onEnded { selecting = nil }, including: selecting == nil ? .subviews : .all)
        #endif
    }

    #if os(iOS)
    private var headerFade: some View {
        GeometryReader { proxy in
            let inset = proxy.safeAreaInsets.top
            let height = inset + headerHeight + DesignTokens.Chat.puckContentGap
            EdgeFade(.top, height: height, solid: (inset + headerHeight) / height)
                .offset(y: -inset)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
    #endif

    private var showsEmptyFlower: Bool {
        close == nil
            && store.transcript(in: threadId).isEmpty
            && store.queuedMessages(in: threadId).isEmpty
            && !store.showsStreaming(in: threadId)
    }

    private var chrome: some View {
        VStack(spacing: 0) {
            header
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
            VStack(spacing: 0) {
                #if os(iOS)
                if !attachments.isEmpty {
                    AttachmentChips(attachments: attachments, retry: uploadFailed ? { deliver(draft, clearDraft: true) } : nil) { id in
                        attachments.removeAll { $0.id == id }
                        uploadFailed = false
                    }
                        .padding(.bottom, DesignTokens.Chat.listMarkerGap)
                }
                #endif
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
    }

    private var composer: some View {
        ChatInputBar(
            text: $draft,
            focused: $inputFocused,
            sending: uploading,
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

    private var avatarBusy: Bool {
        if ownerAwaited { return true }
        return store.isBusy(in: threadId)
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
            .himawariScreenBackground()
            .task(id: threadId) {
                olderSteps = 0
                showsWholeHistory = false
                userHasScrolled = false
                landedOnLatest = false
                MainThreadWatch.start()
                store.watch(threadId)
                await store.load(threadId)
            }
            .onDisappear {
                store.unwatch()
                Task { await voice?.cancel() }
            }
            .onAppear {
                if opensAttachSheet, attachLimits != nil { attachOpen = true }
                if showsCopied { copiedShown = true }
                if let startsReplyTo { replyingTo = store.messages(in: threadId).first { $0.messageId == startsReplyTo } }
                if let opensSelectText, let message = store.messages(in: threadId).first(where: { $0.messageId == opensSelectText }) {
                    selecting = SelectableMessage(id: message.messageId, text: store.texts[message.contentRef] ?? "", fromAgent: message.role == .agent)
                }
            }
    }

    private var problemShown: Binding<Bool> {
        Binding(get: { attachProblem != nil }, set: { if !$0 { attachProblem = nil } })
    }

    private var withAlerts: some View {
        withLifecycle
            .alert(attachProblem ?? "", isPresented: problemShown) {
                Button(L.text("common.ok"), role: .cancel) {}
            }
            #if os(iOS)
            .sheet(isPresented: $attachOpen) { attachSheet }
            #endif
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
                attachProblem = Self.describe(failure)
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
            .task(id: copiedCount) {
                guard copiedCount > 0 else { return }
                try? await Task.sleep(for: .seconds(DesignTokens.Chat.copiedToastSeconds))
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { copiedShown = false }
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
            .fileViewer($viewing)
            .environment(\.openURL, OpenURLAction { url in
                guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return .systemAction }
                safari = SafariLink(url: url)
                return .handled
            })
            #endif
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
            reply: close == nil ? { startReply(to: message) } : nil,
            copy: { copyToPasteboard(MessageCopy.text(raw, fromAgent: fromAgent)) },
            select: { selecting = SelectableMessage(id: message.messageId, text: raw, fromAgent: fromAgent) },
            why: explains(message) ? { toggleWhy(message) } : nil,
            steps: stepsAction(for: message),
            sentAt: BubbleDates.date(message.committedAt)
        )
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

    private func closeWhy(_ message: ThreadMessage) {
        guard explained.contains(message.messageId) else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            _ = explained.remove(message.messageId)
        }
    }

    private func toggleWhy(_ message: ThreadMessage) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            if explained.contains(message.messageId) {
                explained.remove(message.messageId)
            } else {
                explained.insert(message.messageId)
            }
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
            return MessageMenuActions(reply: whole.reply, copy: { copyToPasteboard(code) }, select: whole.select, why: whole.why, steps: whole.steps)
        }
    }

    #if os(iOS)
    private static let attachAvailable = true
    #else
    private static let attachAvailable = false
    #endif

    private var header: some View {
        ZStack(alignment: .top) {
            if let close {
                HStack {
                    GlassCircleButton(Text(L.text("chat.back")), action: close) {
                        Icon(.chevronLeft, size: DesignTokens.IconSize.glassButton)
                    }
                    Spacer()
                }
                .padding(.horizontal, DesignTokens.Size.pagePaddingX)
                .frame(height: DesignTokens.Chat.puckSize)
            }
            VStack(spacing: DesignTokens.Chat.puckBannerGap) {
                ChatPuck(busy: avatarBusy, open: openHerPage)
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
        DesignTokens.Chat.puckTop + DesignTokens.Chat.puckSize
            + (store.offlineShown ? DesignTokens.Chat.puckBannerGap + DesignTokens.Avatar.backgroundPillHeight : 0)
            + (shownBackgroundWork == nil ? 0 : DesignTokens.Chat.puckBannerGap + DesignTokens.Avatar.backgroundPillHeight)
    }

    private var shownBackgroundWork: BackgroundWork? {
        guard close == nil, let work = store.backgroundWork, work.showsEntry else { return nil }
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
        let models = rows.map { model(of: $0, placed: placed[$0.id] ?? ChatRow.lone, answered: answered) }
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
        return ScrollView {
            VStack(spacing: 0) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in
                        ChatRowView(model: model(of: row, placed: placed[row.id] ?? ChatRow.lone, answered: answered), actions: actions)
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
                if let line = store.processLine(for: runId, in: threadId), line.showsInTranscript {
                    rows.append(.process(runId: runId, line: line, failed: store.run(runId, in: threadId)?.status == "failed", since: line.isInProgress ? ProcessLine.startedAt(records: store.executions[runId] ?? []) : nil, resendable: line.offersRetry && store.resendableText(forRun: runId, in: threadId) != nil))
                }
            }
        }
        rows += store.acceptedMessages(in: threadId).map(ChatRow.sent)
        if store.awaitsReply(in: threadId) { rows.append(.awaiting) }
        if store.showsStreaming(in: threadId) { rows.append(.streaming) }
        rows += store.queuedMessages(in: threadId).map(ChatRow.queued)
        return rows
    }

    private var herWidth: CGFloat {
        screenWidth > 0 ? screenWidth - DesignTokens.Chat.bubbleEdge - DesignTokens.Chat.bubbleHerRoom : .infinity
    }

    private var ownerWidth: CGFloat {
        screenWidth > 0 ? screenWidth * DesignTokens.Chat.bubbleOwnerShare : DesignTokens.Size.bubbleMaxWidth
    }

    private func model(of row: ChatRow, placed: BubblePlacement, answered: Set<String>) -> ChatRowModel {
        var text: String?
        var quote: BubbleQuote?
        var flashes = false
        var why = ChatRowWhy.none
        var usedConversations: [RecalledConversationItem] = []
        var hasSteps = false
        switch row {
        case let .message(message):
            text = store.texts[message.contentRef]
            hasSteps = finishedSteps(of: message) != nil
            if explains(message) {
                why = explained.contains(message.messageId) ? .open : explainsSpoken(message) ? .closed : .none
            }
            if why == .open { usedConversations = recalledItems(message) }
            if message.role == .owner, message.chosenFrom == nil { quote = self.quote(inside: text) }
            flashes = flashing == message.messageId
        case let .queued(item):
            quote = self.quote(inside: item.message.text)
        case let .sent(message):
            quote = self.quote(inside: message.text)
        default:
            break
        }
        return ChatRowModel(row: row, text: text, quote: quote, placement: placed, herWidth: herWidth, ownerWidth: ownerWidth, flashing: flashes, online: store.connection == .online, why: why, recalled: usedConversations, hasSteps: hasSteps, optionsAnswered: row.messageId.map(answered.contains) ?? false, selecting: row.messageId != nil && row.messageId == selecting?.id)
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
            toggleWhy: { toggleWhy($0) },
            closeWhy: { closeWhy($0) },
            openFile: { openFile($0, in: $1) },
            explanation: { [explainSpoken] message in message.spoken ? explainSpoken?(message) : nil },
            openApprovals: openHerPage,
            approvalCard: approvalCard.map { make in { runId in make(runId) { openHerPage?() } } },
            openSteps: { runId in shownSteps = ShownSteps(id: runId, runId: runId) },
            streamingBubble: { [store, threadId] width in AnyView(StreamingBubble(store: store, threadId: threadId, maxWidth: width)) },
            endSelect: { selecting = nil }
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
        guard chooseOption != nil || launchOption != nil else { return nil }
        let threadId = threadId
        let chooseOption = chooseOption
        let launchOption = launchOption
        return { item in
            if let launch = item.launch {
                try await launchOption?(launch)
            } else {
                try await chooseOption?(threadId, message, item)
            }
        }
    }

    private var stopAction: (() -> Void)? {
        if uploading { return { uploadTask?.cancel() } }
        guard let stopRun, !stopping, let run = store.workingRun(in: threadId) else { return nil }
        return {
            Haptics.shared.report(.stopPressed)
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
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !carried.isEmpty, !uploading else { return }
        Haptics.shared.report(.messageSent)
        let replyTo = clearDraft ? replyingTo?.messageId : nil
        if clearDraft { replyingTo = nil }
        let text = MessageReply.compose(replyingTo: replyTo, text: text)
        if carried.isEmpty {
            if clearDraft { draft = "" }
            Task { await store.send(text, in: threadId, messageId: messageId) }
            return
        }
        uploading = true
        let watchdog = Task {
            try? await Task.sleep(for: Self.uploadLimit)
            uploadTask?.cancel()
        }
        uploadTask = Task {
            defer {
                watchdog.cancel()
                uploading = false
                uploadTask = nil
            }
            do {
                try await store.send(text, attachments: carried, requestId: sendRequestId, in: threadId, messageId: messageId)
                attachments.removeAll { item in carried.contains { $0.id == item.id } }
                sendRequestId = OutgoingMessage.newId()
                uploadFailed = false
                if clearDraft { draft = "" }
            } catch let problem as ChatAttachmentProblem {
                uploadFailed = problem == .uploadFailed
                attachProblem = Self.describe(problem)
            } catch {
                uploadFailed = true
                attachProblem = L.text("attach.problem.upload")
            }
        }
    }

    static let uploadLimit: Duration = .seconds(90)

    static func describe(_ problem: ChatAttachmentProblem) -> String {
        switch problem {
        case .serverOutdated: L.text("attach.problem.outdated")
        case let .tooMany(limit): L.format("attach.problem.tooMany", limit)
        case .tooLarge: L.text("attach.problem.tooLarge")
        case .uploadFailed: L.text("attach.problem.upload")
        case .imagesUnsupported: L.text("attach.problem.images")
        }
    }

    #if os(iOS)
    static func describe(_ failure: AttachFailure) -> String {
        switch failure {
        case .noLocation: L.text("attach.problem.location")
        case .tooLarge: L.format("attach.problem.fileTooLarge", ChatAttachmentPlanner.maxFileBytes / ChatAttachmentPlanner.bytesPerMegabyte)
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
    var why: ChatRowWhy
    var recalled: [RecalledConversationItem]
    let hasSteps: Bool
    var optionsAnswered = false
    var selecting = false
    var part: AnswerPart?
}

struct AnswerPart: Equatable {
    let blocks: Range<Int>
    let first: Bool
    let last: Bool
}

enum ChatRowWhy: Equatable {
    case none
    case closed
    case open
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
    let toggleWhy: (ThreadMessage) -> Void
    let closeWhy: (ThreadMessage) -> Void
    let openFile: (_ file: MessageFile, _ group: [MessageFile]) -> Void
    let explanation: (ThreadMessage) -> AnyView?
    let openApprovals: (() -> Void)?
    let approvalCard: ((String) -> AnyView)?
    let openSteps: (String) -> Void
    let streamingBubble: (CGFloat) -> AnyView
    let endSelect: () -> Void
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
            content
        }
        .padding(.top, model.part.map { $0.first ? Self.gap(model.placement.gapAbove) : DesignTokens.Chat.answerBlockGap } ?? Self.gap(model.placement.gapAbove))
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
                    if message.role == .agent, model.part?.first ?? true, let runId = message.runId { await actions.showExecution(runId) }
                }
        case let .process(runId, line, failed, since, resendable):
            if resendable {
                VStack(alignment: .leading, spacing: DesignTokens.ProcessRow.gap) {
                    processRow(runId: runId, line: line, failed: failed, since: since)
                    Button(L.text("process.retry")) { actions.resend(runId) }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .accessibilityIdentifier("process.retry")
                }
            } else {
                processRow(runId: runId, line: line, failed: failed, since: since)
            }
        case let .sent(message):
            OwnerBubble(text: message.text, quote: model.quote, maxWidth: model.ownerWidth)
        case .awaiting:
            ProcessRowView(line: .thinking, failed: false)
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

    @ViewBuilder
    private func processRow(runId: String, line: ProcessLine, failed: Bool, since: Date?) -> some View {
        if case .waiting = line, let card = actions.approvalCard {
            VStack(alignment: .leading, spacing: 12) {
                ProcessRowView(line: line, failed: failed)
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
            .controlSize(.small)
            .tint(Color.hmSun)
            .task(id: runId) { await actions.showExecution(runId) }
        } else {
            ProcessRowView(line: line, failed: failed, since: since, openSteps: { actions.openSteps(runId) })
                .task(id: runId) { await actions.showExecution(runId) }
        }
    }

    @ViewBuilder
    private func messageRow(_ message: ThreadMessage) -> some View {
        let text = model.text ?? ""
        switch message.role {
        case .agent:
            let last = model.part?.last ?? true
            VStack(alignment: .leading, spacing: DesignTokens.Options.afterMessage) {
                HerBubble(text: text, failed: message.status == .failed, maxWidth: model.herWidth, copyCode: actions.copyCode, codeMenu: actions.codeMenu(message), menu: actions.menu(message), selecting: model.selecting, endSelect: actions.endSelect, sentAt: last ? BubbleDates.date(message.committedAt) : nil, blockRange: model.part?.blocks)
                if last, !message.files.isEmpty {
                    MessageFilesView(files: message.files, open: actions.openFile)
                        .frame(maxWidth: model.herWidth, alignment: .leading)
                }
                if last {
                    ForEach(message.memoryNotices) { notice in
                        MemoryNoticeLine(notice: notice)
                    }
                }
                if last, let options = message.options, !model.optionsAnswered {
                    MessageOptionsView(options: options, choose: actions.choose(message))
                        .transition(.opacity.combined(with: .move(edge: .top)))
                }
                if last, model.why != .none {
                    why(message)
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

extension ChatRowView {
    @ViewBuilder
    fileprivate func why(_ message: ThreadMessage) -> some View {
        let open = model.why == .open
        Button {
            actions.toggleWhy(message)
        } label: {
            Label(L.text(open ? "chat.why.hide" : "chat.why"), systemImage: "questionmark.circle")
                .font(.subheadline)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(Color.hmSun)
        .accessibilityValue(L.text(open ? "chat.why.open" : "chat.why.closed"))
        if open, let explanation = actions.explanation(message) {
            explanation
                .environment(\.collapseExplanation, { actions.closeWhy(message) })
                .transition(.opacity.combined(with: .move(edge: .top)))
        }
        if open, !model.recalled.isEmpty {
            RecalledConversationsCard(items: model.recalled, jump: actions.jump)
                .transition(.opacity.combined(with: .move(edge: .top)))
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

    static let lone = BubblePlacement(timeAbove: nil, gapAbove: .newSpeaker)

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
        case let .queued(item): "queued:\(item.id)"
        case let .sent(message): "sent:\(message.messageId)"
        case .awaiting: "awaiting"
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
        case .process, .awaiting:
            return .step(id: id)
        case .streaming:
            return BubbleEntry(id: id, speaker: .her, at: nil)
        case .queued, .sent:
            return BubbleEntry(id: id, speaker: .owner, at: nil)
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
    var blockRange: Range<Int>?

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
            SelectableTextView(attributed: SelectableText.attributed(SelectableMessage(id: "", text: text, fromAgent: true)), end: endSelect)
                .bubble(.her)
        } else {
            answer
        }
        #else
        answer
        #endif
    }

    private var answer: some View {
        AnswerText(text: text, streaming: streaming, muted: failed, copyCode: copyCode, codeMenu: codeMenu, blockRange: blockRange)
            .bubble(.her, menu: menu)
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
                Label {
                    Text(attachment.name).hmType(DesignTokens.TypeScale.secondary)
                } icon: {
                    Icon(attachment.kind == .image ? .photo : .fileText, size: DesignTokens.Chat.attachRowIcon)
                }
                .foregroundStyle(Color.hmMuted)
            }
            if quote != nil || !shown.text.isEmpty {
                VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
                    if let quote {
                        if let target = quote.targetId {
                            Button { jump(target) } label: { ReplyQuoteView(quote: quote, lines: 2, onInk: true) }
                                .buttonStyle(.pressable)
                                .padding(.bottom, DesignTokens.Chat.listGap)
                        } else {
                            ReplyQuoteView(quote: quote, lines: 2, onInk: true)
                                .padding(.bottom, DesignTokens.Chat.listGap)
                        }
                    }
                    if !shown.text.isEmpty {
                        ownerText(shown.text)
                    }
                }
                .foregroundStyle(Color.hmOnBubbleOwner)
                .tint(Color.hmOnBubbleOwner)
                .bubble(.owner, menu: selecting ? nil : menu)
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
    @ViewBuilder
    fileprivate func ownerText(_ shown: String) -> some View {
        #if os(iOS)
        if selecting {
            SelectableTextView(attributed: SelectableText.attributed(SelectableMessage(id: "", text: shown, fromAgent: false), color: .hmOnBubbleOwner), end: endSelect)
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

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            OwnerBubble(text: item.message.text, quote: quote, maxWidth: maxWidth)
            Group {
                switch item.state {
                case .failed:
                    HStack(spacing: 12) {
                        Text(L.text("chat.queued.failed"))
                            .foregroundStyle(Color.hmDanger)
                        Button(L.text("chat.queued.retry"), action: retry)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.hmSun)
                        Button(L.text("chat.queued.discard"), action: discard)
                            .fontWeight(.semibold)
                            .foregroundStyle(Color.hmSun)
                    }
                case .waiting where !online || item.attempts > 0:
                    HStack(spacing: 12) {
                        Text(L.text("chat.queued.offline"))
                            .foregroundStyle(Color.hmDanger)
                        Button(action: retry) {
                            Text(L.text("chat.queued.retryNow"))
                                .fontWeight(.semibold)
                                .foregroundStyle(Color.hmSun)
                                .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.pressable)
                    }
                case .waiting, .sending:
                    Text(L.text("chat.queued.sending"))
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .hmType(DesignTokens.TypeScale.caption)
            .buttonStyle(.pressable)
            .frame(minHeight: DesignTokens.Size.minTapTarget)
            .contentShape(Rectangle())
            .padding(.vertical, -(DesignTokens.Size.minTapTarget - (DesignTokens.TypeScale.caption.lineHeight ?? DesignTokens.Size.minTapTarget)) / 2)
            .padding(.trailing, 6)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}
