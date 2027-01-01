import HimawariCore
import HimawariDesign
import SwiftUI

struct TranscriptDoors {
    let openLink: @MainActor (URL) -> OpenURLAction.Result
    let openBrowser: @MainActor (BrowserLiveOpening) -> Void
    #if os(iOS)
    let lift: LiftBoard
    #endif
}

struct ChatTranscript: View, Equatable {
    nonisolated let store: ChatStore
    nonisolated let threadId: String
    nonisolated let state: TranscriptState
    nonisolated let call: VoiceConversation?
    nonisolated let reconnecting: Bool
    nonisolated let approvals: ApprovalCards
    nonisolated let offers: ChatRowActions.Offers
    let actions: ChatRowActions
    let doors: TranscriptDoors
    @ScaledMetric(relativeTo: .body) private var minRowHeight: CGFloat = 40
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(store: ChatStore, threadId: String, state: TranscriptState, call: VoiceConversation?, reconnecting: Bool, approvals: ApprovalCards, actions: ChatRowActions, doors: TranscriptDoors) {
        self.store = store
        self.threadId = threadId
        self.state = state
        self.call = call
        self.reconnecting = reconnecting
        self.approvals = approvals
        self.actions = actions
        self.doors = doors
        offers = actions.offers
    }

    nonisolated static func == (lhs: ChatTranscript, rhs: ChatTranscript) -> Bool {
        lhs.store === rhs.store && lhs.threadId == rhs.threadId && lhs.state === rhs.state && lhs.call === rhs.call
            && lhs.reconnecting == rhs.reconnecting && lhs.approvals == rhs.approvals && lhs.offers == rhs.offers
    }

    var body: some View {
        HoldsWhileCoveringScrolls { transcript }
            .environment(\.processOffline, store.offlineShown)
            .environment(\.writtenSoFar, { [store] itemId in store.written[itemId]?.text })
            .environment(\.chatAttachmentImage, { [store] ref in await store.attachmentImage(ref) })
            .environment(\.chatFileStatus, { [store] ref in store.fileStatus(ref) })
            .environment(\.chatOpenSentFile, { [store] attachment in try await store.openSent(attachment) })
            .environment(\.chatPreparingProblem, { [store] messageId in store.preparingProblems[messageId].map { ChatView.describe($0) } })
            .environment(\.chatFilePreview, { [store] file in await store.previewCopy(of: file) })
            .environment(\.openURL, OpenURLAction { doors.openLink($0) })
            .environment(\.openBrowserLive, doors.openBrowser)
            #if os(iOS)
            .environment(\.liftBoard, doors.lift)
            #endif
    }

    private var transcript: some View {
        let window = state.window(minRowHeight: minRowHeight)
        let (page, models) = MainWork.shared.measure("chat-rows") {
            let page = store.rowPage(in: threadId, approvals: approvals, captions: call?.captionSpots(in: threadId) ?? [], closedBrowsers: state.closedBrowsers, limit: window.rowLimit)
            return (page, store.rowModels(of: store.rows(on: page, marking: state.deleted, in: threadId), in: threadId, look: look))
        }
        MainThreadWatch.setContext("rows=\(page.rows.count)/\(store.messages(in: threadId).count)")
        #if DEBUG
        TranscriptBuilds.shared.built()
        #endif
        return TranscriptStage(
            store: store,
            threadId: threadId,
            state: state,
            reconnecting: reconnecting,
            models: models,
            actions: actions,
            showMore: page.hidesOlder ? { state.showMore(than: window) } : nil
        )
        .onChange(of: store.revealRequest) { _, request in
            if let request { reveal(request) }
        }
        .onAppear {
            if let request = store.pendingReveal { reveal(request) }
        }
        .onChange(of: state.latestJumps) { _, _ in state.showOnlyTheLatest() }
        .task(id: state.jump) { await letTheFlashFade() }
    }

    private var look: ChatRowLook {
        let width = state.picking == nil || state.width == 0 ? state.width : state.width - RoundMarkedRow<EmptyView>.column
        return ChatRowLook(
            herWidth: width > 0 ? Self.herWidth(width) : .infinity,
            ownerWidth: width > 0 ? width * DesignTokens.Chat.bubbleOwnerShare : DesignTokens.Size.bubbleMaxWidth,
            flashing: state.flashing,
            pointed: state.pointed,
            selecting: state.selecting,
            picking: state.picking,
            puttingBack: state.puttingBack
        )
    }

    private static func herWidth(_ width: CGFloat) -> CGFloat {
        #if os(iOS)
        width - 2 * DesignTokens.Chat.bubbleEdge
        #else
        width * DesignTokens.Mac.chatHerShare
        #endif
    }

    private func reveal(_ request: MessageReveal) {
        guard request.threadId == threadId else { return }
        actions.jump(request.messageId)
        store.revealShown(request)
    }

    private func letTheFlashFade() async {
        guard state.flashing != nil else { return }
        try? await Task.sleep(for: .seconds(state.pointed == nil ? DesignTokens.Chat.replyFlashSeconds : DesignTokens.Chat.replyWordsFlashSeconds))
        guard !Task.isCancelled else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) {
            state.flashing = nil
            state.pointed = nil
        }
    }
}

struct TranscriptStage: View {
    let store: ChatStore
    let threadId: String
    let state: TranscriptState
    let reconnecting: Bool
    let models: [ChatRowModel]
    let actions: ChatRowActions
    let showMore: (() -> Void)?
    @Environment(\.transcriptScrollsToTopAfter) private var scrollToTopAfter
    @Environment(\.chatInsidePage) private var insidePage
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(iOS)
    @PuckSide private var puckSide: CGFloat
    @State private var timeReveal = TimeReveal()
    @ScaledMetric(relativeTo: .caption) private var timeRevealWidth: CGFloat = 64
    @Environment(\.chatShowsSentTimes) private var showsSentTimes
    #else
    @State private var userHasScrolled = false
    @State private var atLatest = false
    @State private var landedOnLatest = false
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var onScreen: Set<String> = []
    private static let shownShare = 0.05
    private static let end = "transcript.end"
    static let landingSettle = Duration.milliseconds(600)
    static let widenedSettle = Duration.milliseconds(80)
    #endif

    #if os(iOS)
    private var topInset: CGFloat {
        max(headerInset, state.sightBottom > 0 ? state.sightBottom + DesignTokens.Chat.edgeHaloRing : 0)
    }

    private var headerInset: CGFloat {
        guard !insidePage else {
            return DesignTokens.Chat.puckTop + (reconnecting ? DesignTokens.Chat.puckBannerGap + state.pillsHeight : 0)
        }
        return DesignTokens.Chat.puckTop + puckSide
            + (reconnecting ? DesignTokens.Chat.puckBannerGap + state.pillsHeight : 0)
            + DesignTokens.Chat.edgeHaloRing
    }
    #endif

    private func farFromLatest(_ far: Bool) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { state.farFromLatest = far }
    }

    #if os(iOS)
    var body: some View {
        TranscriptCollection(
            threadId: threadId,
            models: models,
            actions: actions,
            topInset: topInset,
            bottomInset: state.bottomInset,
            timeReveal: timeReveal,
            jump: state.jump,
            latestJumps: state.latestJumps,
            reduceMotion: reduceMotion,
            farFromLatest: farFromLatest,
            nearLatest: { state.nearLatest = $0 },
            nearTop: { showMore?() },
            watched: state.watched,
            found: { state.found($0, $1) },
            scrollsToTopAfter: scrollToTopAfter
        )
        .environment(\.timeRevealWidth, timeRevealWidth)
        .ignoresSafeArea(.container)
        .gesture(TimeRevealGesture(reveal: timeReveal, travel: TimeReveal.travel(labelWidth: timeRevealWidth), reduceMotion: reduceMotion))
        .onAppear {
            if showsSentTimes { timeReveal.offset = TimeReveal.travel(labelWidth: timeRevealWidth) }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { state.fit($0) }
    }
    #else
    var body: some View {
        ScrollViewReader { proxy in
            scroll
                .task {
                    guard let scrollToTopAfter else { return }
                    try? await Task.sleep(for: .seconds(scrollToTopAfter))
                    guard let first = models.first else { return }
                    withAnimation(.easeInOut(duration: 3)) { proxy.scrollTo(first.row.id, anchor: .top) }
                }
                .task(id: state.jump) {
                    guard let jump = state.jump else { return }
                    if jump.widens { try? await Task.sleep(for: Self.widenedSettle) }
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) { proxy.scrollTo(jump.rowId, anchor: .center) }
                }
                .onChange(of: state.latestJumps) { _, _ in
                    Task {
                        for delay in state.latestCollapses ? [80, 400, 1000] : [0] {
                            if delay > 0 { try? await Task.sleep(for: .milliseconds(delay)) }
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) { proxy.scrollTo(Self.end, anchor: .bottom) }
                        }
                    }
                }
        }
        .task(id: WatchedAnswer(rowId: state.watched, onScreen: state.watched == nil ? [] : onScreen)) {
            guard let watched = state.watched else { return }
            try? await Task.sleep(for: Self.widenedSettle)
            if !Task.isCancelled { state.found(watched, spot(of: watched)) }
        }
        .onChange(of: threadId) { _, _ in
            userHasScrolled = false
            landedOnLatest = false
        }
    }

    private struct WatchedAnswer: Equatable {
        let rowId: String?
        let onScreen: Set<String>
    }

    private func spot(of rowId: String) -> AnswerSpot {
        if onScreen.contains(rowId) { return .onScreen }
        let order = models.map(\.row.id)
        guard let place = order.firstIndex(of: rowId), let first = order.firstIndex(where: onScreen.contains) else { return .above }
        return place < first ? .above : .below
    }

    private var scroll: some View {
        ScrollView {
            VStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(models, id: \.row.id) { model in
                        ChatRowView(model: model, actions: actions)
                            .equatable()
                            .modifier(RaisedWhileHovered())
                            .onScrollVisibilityChange(threshold: Self.shownShare) { shows in
                                if shows { onScreen.insert(model.row.id) } else { onScreen.remove(model.row.id) }
                            }
                    }
                }
                .frame(maxWidth: DesignTokens.Mac.chatColumnMaxWidth)
                .padding(.horizontal, DesignTokens.Mac.chatPaddingX)
                .frame(minWidth: .zero, maxWidth: .infinity)
                .padding(.top, DesignTokens.Mac.detailPaddingTop)
                .padding(.bottom, state.bottomInset + DesignTokens.Mac.hoverRoom)
                Color.clear
                    .frame(height: .zero)
                    .id(Self.end)
            }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { state.fit(Self.column($0)) }
        .onScrollGeometryChange(for: NearTop.self) { geometry in
            NearTop(isNear: geometry.visibleRect.minY < geometry.containerSize.height, contentHeight: geometry.contentSize.height)
        } action: { _, top in
            if userHasScrolled, top.isNear { showMore?() }
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentSize.height - geometry.visibleRect.maxY > geometry.containerSize.height
        } action: { _, far in
            farFromLatest(far)
        }
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            max(0, (geometry.contentSize.height - geometry.visibleRect.maxY).rounded())
        } action: { _, gap in
            if atLatest != (gap <= 1) { atLatest = gap <= 1 }
            let near = gap <= DesignTokens.Chat.edgeLatestWithin
            if state.nearLatest != near { state.nearLatest = near }
            if !atLatest, !userHasScrolled, !landedOnLatest { position.scrollTo(edge: .bottom) }
        }
        .task(id: atLatest && !models.isEmpty) {
            guard atLatest, !models.isEmpty, !landedOnLatest else { return }
            try? await Task.sleep(for: Self.landingSettle)
            if !Task.isCancelled { landedOnLatest = true }
        }
        .scrollPosition($position)
        .onScrollPhaseChange { _, phase in
            if phase == .interacting || phase == .decelerating { userHasScrolled = true }
        }
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .scrollIndicators(.never)
    }

    static func column(_ size: CGSize) -> CGSize {
        CGSize(width: max(0, min(size.width - 2 * DesignTokens.Mac.chatPaddingX, DesignTokens.Mac.chatColumnMaxWidth)), height: size.height)
    }

    private struct NearTop: Equatable {
        let isNear: Bool
        let contentHeight: CGFloat
    }
    #endif
}

struct JumpToLatestSpot: View {
    let state: TranscriptState
    let words: (_ messageId: String) -> String
    let jump: (_ messageId: String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let offScreen = state.answerOffScreen
        HStack(spacing: DesignTokens.Chat.edgeJumpGap) {
            if let offScreen {
                AnswerReadyButton(question: words(offScreen.answer.question), above: offScreen.spot == .above) { jump(offScreen.answer.messageId) }
                    .transition(reduceMotion ? .identity : .opacity)
            }
            if offScreen == nil || state.farFromLatest {
                JumpToLatestButton { state.goToLatest() }
                    .onAppear { MainWork.shared.note(MainWork.jumpButtonBuilt) }
                    .disabled(!state.farFromLatest)
                    .allowsHitTesting(state.farFromLatest)
                    .accessibilityHidden(!state.farFromLatest)
                    .background { CircleHalo(inner: DesignTokens.Chat.edgeJump / 2, outer: DesignTokens.Chat.edgeJump / 2 + DesignTokens.Chat.edgeHaloRing) }
                    .opacity(state.farFromLatest ? 1 : 0)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: offScreen?.answer)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, DesignTokens.Chat.bubbleEdge)
        .padding(.bottom, DesignTokens.Chat.edgeJumpGap)
    }
}
