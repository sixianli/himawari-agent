import Foundation
import HimawariCore
import Observation
#if canImport(os)
import os
#endif

public struct MessageReveal: Sendable, Equatable {
    public let threadId: String
    public let messageId: String
    let nonce: Int
}

public enum ChatConnection: Sendable, Equatable {
    case offline
    case connecting
    case online
}

public enum StepImage: Sendable, Equatable {
    case shown(Data)
    case gone
    case unreadable
}

@MainActor
@Observable
public final class ChatStore {
    public internal(set) var threads: [ThreadSummary] = []
    public let texts = ObservedByKey<String>()
    public let details = ObservedByKey<ThreadDetail>()
    let outlines = ObservedByKey<ChatOutline>()
    private let ongoingOutlines = ObservedByKey<OngoingOutline>()
    private let motions = ObservedByKey<String>()
    private let phoneLeft = ObservedByKey<Date>()
    private let pages = ObservedByKey<ProcessStep>()
    public internal(set) var queued: [OutboxItem] = []
    public internal(set) var accepted: [OutgoingMessage] = []
    public internal(set) var preparing: [OutboxItem] = []
    private(set) var handedOver: [HandedOverMessage] = []
    public internal(set) var fileStages: [String: ChatFileStage] = [:]
    public internal(set) var preparingProblems: [String: ChatAttachmentProblem] = [:]
    private var sending: [String: OutgoingMessage] = [:]
    public let streaming = ObservedByKey<[StreamingReply]>()
    public let streamingRuns = ObservedByKey<[String]>()
    public let streamingVisibleRuns = ObservedByKey<[String]>()
    public internal(set) var connection: ChatConnection = .offline {
        didSet {
            notice?.connectionChanged(online: connection == .online)
            if connection == .online, oldValue != .online { DrawingStage.shared.tryUnreachableAgain() }
            onConnectionChange?(connection == .online, offlineShown)
        }
    }
    public internal(set) var offlineShown = false {
        didSet { if offlineShown != oldValue { onConnectionChange?(connection == .online, offlineShown) } }
    }
    public internal(set) var written: [String: WrittenText] = [:]
    public private(set) var loadingThreads = false
    public let executions = ObservedByKey<[ExecutionRecord]>()
    public internal(set) var backgroundWork: BackgroundWork? {
        didSet { for threadId in outlines.peekedAll.keys { outlineOngoing(in: threadId) } }
    }
    var stepResults: [String: [String: StepResult]] = [:]
    var writingSteps: [String: Set<String>] = [:]
    public internal(set) var taskTrees: [String: TaskTree] = [:]
    public internal(set) var onlineComputers: [String: OnlineComputer] = [:]
    private(set) var unreadableOnlineComputers: Set<String> = []
    public internal(set) var roundSummaries: [String: RoundSummary] = [:]
    public let held = ObservedByKey<[DoneAction]>()
    public private(set) var withdrawingHeld = false
    private(set) var startedAgain: [String: Date] = [:]
    public var failedWithdraw = false
    public private(set) var revealRequest: MessageReveal?
    private(set) var askedBrowser: BrowserLiveOpening?
    public private(set) var pendingReveal: MessageReveal?

    @ObservationIgnored let api: DeviceAPI
    @ObservationIgnored private var stepImages = ImageMemory()
    private(set) var wordsNotMoved: Set<String> = []
    @ObservationIgnored private var indexes: [String: (index: TranscriptIndex, checkedAt: Int)] = [:]
    @ObservationIgnored private(set) var indexChecks = 0
    @ObservationIgnored private(set) var readings = RunReadings()
    @ObservationIgnored private let outbox: Outbox
    @ObservationIgnored private let cache: ThreadCache
    @ObservationIgnored private let cacheWriter: ThreadCacheWriter
    @ObservationIgnored private let events: DeviceEventStream
    @ObservationIgnored private let onSessionInvalid: @MainActor () -> Void
    @ObservationIgnored private let onDeviceActions: @MainActor () -> Void
    @ObservationIgnored private let onLooks: @MainActor () -> Void
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var flushing = false
    @ObservationIgnored private var flushAgain = false
    @ObservationIgnored var frozen = false
    #if DEBUG
    @ObservationIgnored public var demoSend: (@MainActor (String) async -> Void)?
    @ObservationIgnored public var demoBrowserLive: BrowserLiveConnect?
    @ObservationIgnored public var demoNow: Date?
    #endif
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var retryFailures = 0
    @ObservationIgnored private var knownRevisions: [String: Int] = [:]
    @ObservationIgnored private var readWhole: Set<String> = []
    @ObservationIgnored private var textLoads: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var executionLoads = ReloadGate<String>()
    @ObservationIgnored private var executionShownThrough: [String: Int] = [:]
    @ObservationIgnored private var executionsLoadedAfterEnd: Set<String> = []
    @ObservationIgnored private var backgroundLoads = ReloadGate<String>()
    @ObservationIgnored private var threadLoads = ReloadGate<String>()
    @ObservationIgnored private var listLoads = ReloadGate<Bool>()
    @ObservationIgnored private let heartbeatSeconds: @Sendable () -> TimeInterval
    @ObservationIgnored private var watched: (threadId: String, stream: DeviceEventStream, task: Task<Void, Never>)?
    @ObservationIgnored let answerLocale: AnswerLocale
    @ObservationIgnored private let images: ImageFitting?
    @ObservationIgnored var attachmentImages = ImageMemory()
    @ObservationIgnored private var preparingWork: [String: PreparedSend] = [:]
    @ObservationIgnored private var preparingTasks: [String: Task<String, Error>] = [:]
    @ObservationIgnored private var preparingWithdrawn: Set<String> = []
    @ObservationIgnored private var preparingResumes: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var preparingFailures: [String: Int] = [:]
    @ObservationIgnored private var sentFileRefs: [String: String] = [:]
    @ObservationIgnored private let localStore: LocalStore
    @ObservationIgnored private let files: ChatFileShelf?
    @ObservationIgnored public let drafts: DraftKeeper
    @ObservationIgnored private var viewers = ThreadViewers()
    @ObservationIgnored private var streamConnections: Int?
    @ObservationIgnored private var notice: OfflineNotice?
    @ObservationIgnored private var networkWatch: NetworkChangeWatch?
    @ObservationIgnored public var onNotification: (@MainActor (DeviceStreamEvent) -> Void)?
    @ObservationIgnored public var heldActions: (any HeldActionsSource)?
    @ObservationIgnored private var heldExpiry: [String: Task<Void, Never>] = [:]
    @ObservationIgnored public var onConnectionChange: (@MainActor (_ online: Bool, _ offlineShown: Bool) -> Void)?
    @ObservationIgnored public var onOwnerSent: (@MainActor () -> Void)?
    @ObservationIgnored public var onHandedOverListed: (@MainActor (Set<String>) -> Void)?
    @ObservationIgnored public var onSendHandedOver: (@MainActor () -> Void)?
    @ObservationIgnored public var onRunEnded: (@MainActor () -> Void)?

    public init(
        api: DeviceAPI,
        store: LocalStore,
        heartbeatSeconds: @escaping @Sendable () -> TimeInterval,
        answerLocale: AnswerLocale = .matching(preferredLanguages: Locale.preferredLanguages),
        onSessionInvalid: @escaping @MainActor () -> Void,
        onDeviceActions: @escaping @MainActor () -> Void = {},
        onLooks: @escaping @MainActor () -> Void = {},
        images: ImageFitting? = nil,
        files: ChatFileShelf? = try? .applicationSupport()
    ) {
        self.api = api
        self.localStore = store
        self.files = files
        drafts = DraftKeeper(store: store, files: files)
        self.images = images
        self.heartbeatSeconds = heartbeatSeconds
        self.answerLocale = answerLocale
        outbox = Outbox(store: store)
        cache = ThreadCache(store: store)
        cacheWriter = ThreadCacheWriter(cache: cache)
        events = DeviceEventStream(http: api.http, cursors: StoredCursor(store: store), heartbeat: heartbeatSeconds)
        self.onSessionInvalid = onSessionInvalid
        self.onDeviceActions = onDeviceActions
        self.onLooks = onLooks
        let snapshot = cache.load()
        threads = snapshot.threads
        texts.replace(with: snapshot.texts)
        details.changed = { [weak self] threadId in self?.outline(threadId) }
        executions.changed = { [weak self] runId in self?.stepped(runId) }
        details.replace(with: snapshot.details)
        streaming.changed = { [weak self] threadId in self?.syncStreamingRuns(in: threadId) }
        notice = OfflineNotice { [weak self] shown in self?.offlineShown = shown }
        restorePreparing()
        pruneShelf()
    }

    public func start() {
        guard !frozen else { return }
        stop()
        tasks.append(Task { [weak self] in
            guard let self else { return }
            for await items in await outbox.updates() {
                queued = items
                settlePreparing(Set(items.map(\.id)))
            }
        })
        tasks.append(Task { [weak self] in
            guard let self else { return }
            connection = .connecting
            for await event in events.start() {
                await handle(event)
            }
            connection = .offline
        })
        networkWatch = NetworkChangeWatch { [weak self] in self?.restartConnections() }
        Task { await refreshThreads() }
        resumePreparing()
    }

    public func stop() {
        preparingResumes.values.forEach { $0.cancel() }
        preparingResumes.removeAll()
        networkWatch = nil
        retryTask?.cancel()
        retryTask = nil
        tasks.forEach { $0.cancel() }
        tasks.removeAll()
        events.stop()
        viewers = ThreadViewers()
        closeWatchedStream()
    }

    public func limitStreams(to connections: Int?) {
        streamConnections = connections
        followViewers()
    }

    public func watch(_ threadId: String, by viewer: ThreadViewers.Viewer = .chat) {
        guard !frozen else { return }
        viewers.look(at: threadId, viewer)
        followViewers()
    }

    private func followViewers() {
        guard let threadId = viewers.shown else {
            closeWatchedStream()
            return
        }
        guard ExecutionStreamPolicy.allowed(streamConnections: streamConnections) else {
            if let streamConnections { StreamDiagnostics.shared.note(.notOpened(path: "threads/\(threadId)/execution-stream", streamConnections: streamConnections)) }
            closeWatchedStream()
            return
        }
        if watched?.threadId == threadId { return }
        closeWatchedStream()
        let stream = DeviceEventStream(http: api.http, path: "threads/\(threadId)/execution-stream", cursors: nil, heartbeat: heartbeatSeconds)
        let task = Task { [weak self] in
            for await event in stream.start() {
                guard let self else { return }
                await self.handle(event)
            }
        }
        watched = (threadId, stream, task)
    }

    public func refreshHeld(_ threadId: String) async {
        guard let heldActions else { return }
        guard let entries = try? await heldActions.held(threadId: threadId) else { return }
        let waiting = entries.filter { $0.canWithdraw && $0.holdUntil != nil }
        held[threadId] = waiting.isEmpty ? nil : waiting
        heldExpiry[threadId]?.cancel()
        guard let last = waiting.compactMap(\.holdUntil).max() else {
            heldExpiry[threadId] = nil
            return
        }
        heldExpiry[threadId] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, last.timeIntervalSinceNow) + 0.5))
            guard !Task.isCancelled, let self else { return }
            await self.refreshHeld(threadId)
        }
    }

    public func withdrawHeld(_ entryIds: [String], in threadId: String) async {
        guard let heldActions, !entryIds.isEmpty, !withdrawingHeld else { return }
        withdrawingHeld = true
        defer { withdrawingHeld = false }
        do {
            try await heldActions.withdraw(entryIds)
        } catch {
            failedWithdraw = true
        }
        await refreshHeld(threadId)
    }

    public func unwatch(by viewer: ThreadViewers.Viewer = .chat) {
        viewers.leave(viewer)
        followViewers()
    }

    private func closeWatchedStream() {
        watched?.task.cancel()
        watched?.stream.stop()
        watched = nil
    }

    public func reconnect() {
        guard !frozen else { return }
        restartConnections()
        Task { await flush() }
    }

    private func restartConnections() {
        notice?.retrying()
        api.http.leaveConnections(of: api.http.connectionRound)
        events.restartConnection()
        watched?.stream.restartConnection()
    }

    public func title(for thread: ThreadSummary) -> String? {
        thread.titleRef.flatMap { texts[$0] }
    }

    public func messages(in threadId: String) -> [ThreadMessage] {
        outlines[threadId]?.messages ?? []
    }

    private func outline(_ threadId: String) {
        outlines.tell(details.peek(threadId).map(ChatOutline.init), for: threadId)
        outlineOngoing(in: threadId)
        noteSteps(in: threadId)
    }

    private func outlineOngoing(in threadId: String) {
        let work = _backgroundWork
        let outline = details.peek(threadId).map { OngoingOutline(OngoingWork(work: work, chat: $0.runs, threadId: threadId)) }
        ongoingOutlines.tell(outline, for: threadId)
    }

    private func stepped(_ runId: String) {
        for (threadId, outline) in outlines.peekedAll where outline.newestRun?.runId == runId || outline.runs.last?.runId == runId {
            noteSteps(in: threadId)
        }
    }

    private func noteSteps(in threadId: String) {
        let outline = outlines.peek(threadId)
        let taken = outline?.newestRun.flatMap { run in executions.peek(run.runId).map { readings.steps(of: run.runId, records: $0) } } ?? []
        motions.tell((taken.last(where: \.isUnderWay) ?? taken.last)?.motion, for: threadId)
        phoneLeft.tell(taken.phoneLeftForYouAt, for: threadId)
        pages.tell(outline?.runs.last.flatMap { ProcessStep.inBrowser(executions.peek($0.runId) ?? []).last(where: \.showsPage) }, for: threadId)
    }

    func transcriptIndex(in threadId: String) -> TranscriptIndex {
        guard let outline = outlines[threadId] else { return .empty }
        let writing = streamingVisibleRuns[threadId] ?? []
        let held = indexes[threadId]
        if let held, held.checkedAt == outlines.changes(of: threadId), held.index.writing == writing { return held.index }
        indexChecks += 1
        let index = held.map(\.index).flatMap { $0.covers(messages: outline.messages, runs: outline.runs, writing: writing) ? $0 : nil }
            ?? TranscriptIndex(messages: outline.messages, runs: outline.runs, writing: writing)
        indexes[threadId] = (index, outlines.changes(of: threadId))
        return index
    }

    public func message(_ messageId: String, in threadId: String) -> ThreadMessage? {
        transcriptIndex(in: threadId).message(messageId)
    }

    func whyNotChosen(_ error: Error, item: MessageOptions.Item, of messageId: String, in threadId: String) async -> OptionProblem? {
        let problem = OptionProblem(error)
        guard problem != .turnedDown, item.launch == nil else { return problem }
        await load(threadId)
        guard let asked = message(messageId, in: threadId), let options = asked.options else { return problem }
        let answers = details[threadId]?.messages.filter { $0.role == .owner && $0.sequence > asked.sequence } ?? []
        let state = options.items.first { $0.optionId == item.optionId }?.state
        if state == .chosen || answers.contains(where: { $0.chosenFrom?.setId == options.setId && $0.chosenFrom?.optionId == item.optionId }) { return nil }
        return state == .open && answers.isEmpty ? problem : .outdated
    }

    public func canReveal(messageId: String, in threadId: String) -> Bool {
        message(messageId, in: threadId) != nil
    }

    public func messageId(showingFile fileId: String, in threadId: String) -> String? {
        messages(in: threadId).last { $0.files.contains { $0.fileId == fileId } }?.messageId
    }

    public func reveal(messageId: String, in threadId: String) {
        let request = MessageReveal(threadId: threadId, messageId: messageId, nonce: (revealRequest?.nonce ?? 0) + 1)
        revealRequest = request
        pendingReveal = request
    }

    private static let readsForPushedWords = 5

    public func bringUp(
        _ words: PushLanding.Words,
        in threadId: String,
        wait: (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    ) async {
        var reads = 0
        await ReadRetry.keepTrying(wait: wait) {
            if show(words, in: threadId) { return true }
            guard await load(threadId) else { return false }
            reads += 1
            return show(words, in: threadId) || reads >= Self.readsForPushedWords
        }
    }

    private func show(_ words: PushLanding.Words, in threadId: String) -> Bool {
        guard let messageId = messageId(of: words, in: threadId) else { return false }
        reveal(messageId: messageId, in: threadId)
        return true
    }

    private func messageId(of words: PushLanding.Words, in threadId: String) -> String? {
        switch words {
        case let .message(messageId):
            return canReveal(messageId: messageId, in: threadId) ? messageId : nil
        case let .run(runId):
            let answer = messages(in: threadId).last { $0.runId == runId && $0.role == .agent }?.messageId
            let question = run(runId, in: threadId)?.progress?.forMessageId
            return answer ?? question.flatMap { canReveal(messageId: $0, in: threadId) ? $0 : nil }
        }
    }

    public func showBrowser(_ opening: BrowserLiveOpening) {
        askedBrowser = opening
    }

    func browserShown() {
        askedBrowser = nil
    }

    public func revealShown(_ request: MessageReveal) {
        if pendingReveal == request { pendingReveal = nil }
    }

    public func queuedMessages(in threadId: String) -> [OutboxItem] {
        let listed = Set(queued.map(\.id))
        let uploading = preparing.filter { !listed.contains($0.id) }
        let leaving = sending.values
            .filter { message in !listed.contains(message.messageId) && !uploading.contains { $0.id == message.messageId } }
            .sorted { $0.createdAt < $1.createdAt }
            .map { OutboxItem(message: $0, state: .waiting, attempts: 0, lastErrorCode: nil) }
        let shared = handedOver.filter { !$0.share.delivered }.map {
            OutboxItem(message: $0.message, state: offlineShown ? .waiting : .sending, attempts: 0, lastErrorCode: nil)
        }
        return (shared + queued + uploading + leaving).filter { $0.message.threadId == threadId }
    }

    public func isPreparing(in threadId: String) -> Bool {
        preparing.contains { $0.message.threadId == threadId && $0.state == .sending }
    }

    private func syncStreamingRuns(in threadId: String) {
        let replies = streaming[threadId] ?? []
        let all = streaming[threadId].map { $0.map(\.runId) }
        let shown = replies.filter { !$0.text.isEmpty }.map(\.runId)
        let visible = shown.isEmpty ? nil : shown
        if all != streamingRuns[threadId] { streamingRuns[threadId] = all }
        if visible != streamingVisibleRuns[threadId] { streamingVisibleRuns[threadId] = visible }
    }

    func streamingRows(in threadId: String) -> [String] {
        (streamingVisibleRuns[threadId] ?? []).filter { transcriptIndex(in: threadId).position(ofRun: $0) != nil }
    }

    public func showsStreaming(in threadId: String) -> Bool {
        !streamingRows(in: threadId).isEmpty
    }

    static func handsOver(_ reply: StreamingReply, to detail: ThreadDetail) -> Bool {
        reply.isSettled(in: detail) || detail.runs.allSatisfy(\.hasEnded)
    }

    public func isBusy(in threadId: String) -> Bool {
        workingRunId(in: threadId) != nil
    }

    func workingRunId(in threadId: String) -> String? {
        outlines[threadId]?.workingRun?.runId
    }

    func canStop(in threadId: String) -> Bool {
        outlines[threadId]?.runs.stoppable != nil
    }

    func status(ofRun runId: String, in threadId: String) -> String? {
        guard let position = transcriptIndex(in: threadId).position(ofRun: runId) else { return nil }
        return outlines[threadId]?.runs[position].status
    }

    public func acceptedMessages(in threadId: String) -> [OutgoingMessage] {
        (handedOver.filter(\.share.delivered).map { $0.message } + accepted).filter { $0.threadId == threadId }
    }

    public func showHandedOver(_ shares: [HandoverWaiting], in threadId: String, pictures: @escaping @Sendable (HandoverWaiting) -> [String: Data]) async {
        guard !frozen else { return }
        var shown: [HandedOverMessage] = []
        for share in shares {
            let known = handedOver.first { $0.id == share.id }
            var found = known?.pictures
            if found == nil { found = await Task.detached(priority: .userInitiated) { pictures(share) }.value }
            let message = known?.message ?? OutgoingMessage(
                messageId: share.messageId,
                serverId: api.serverId(for: share.messageId),
                threadId: threadId,
                expectedRevision: latestRevision(of: threadId),
                text: share.text,
                createdAt: share.sharedAt
            )
            shown.append(HandedOverMessage(share: share, message: message, pictures: found ?? [:]))
        }
        let listed = Set(shown.filter { self.message($0.message.listedId, in: threadId) != nil }.map(\.id))
        shown.removeAll { listed.contains($0.id) }
        let waitingBefore = Set(handedOver.filter { !$0.share.delivered }.map(\.id))
        if handedOver != shown { handedOver = shown }
        if !listed.isEmpty { onHandedOverListed?(listed) }
        if shown.contains(where: { $0.share.delivered && waitingBefore.contains($0.id) }) { await reload(threadId) }
    }

    private func dropHandedOver(_ ids: Set<String>) {
        guard !ids.isEmpty else { return }
        handedOver.removeAll { ids.contains($0.id) }
        onHandedOverListed?(ids)
    }

    public func awaitsReply(in threadId: String) -> Bool {
        acceptedMessages(in: threadId).contains { message($0.listedId, in: threadId) == nil }
    }

    public func isAnswering(in threadId: String) -> Bool {
        isPreparing(in: threadId)
            || sending.values.contains { $0.threadId == threadId }
            || awaitsReply(in: threadId)
            || isBusy(in: threadId)
    }

    public func stoppableRun(in threadId: String) -> ThreadRunSummary? {
        details[threadId]?.runs.stoppable
    }

    public var serverNow: Date { api.http.correctedNow }

    public func latestBrowserRun(in threadId: String) -> String? {
        details[threadId]?.runs.last { run in
            executions[run.runId].map { readings.showedAPage(run.runId, records: $0) } ?? false
        }?.runId
    }

    public func pageToShow(in threadId: String, since: Date) -> ProcessStep? {
        pages[threadId].flatMap { $0.startedAt >= since ? $0 : nil }
    }

    func watchedRun(_ runId: String?, in threadId: String) -> ThreadRunSummary? {
        runId.flatMap { run($0, in: threadId) }.flatMap { $0.hasEnded ? nil : $0 }
    }

    func browserLiveStanding(in threadId: String, watching runId: String?) -> BrowserLiveStanding {
        let runs = watchedRun(runId, in: threadId).map { [$0] } ?? details[threadId]?.runs ?? []
        return BrowserLiveStanding(runs: runs, answering: isAnswering(in: threadId)) { [weak self] runId in
            self?.run(runId, in: threadId)?.progress?.line == .waiting
        }
    }

    public func workingRun(in threadId: String) -> ThreadRunSummary? {
        details[threadId]?.runs.last { $0.isWorking && !$0.inBackground }
    }

    public func streamingText(in threadId: String) -> String? {
        streamingReply(in: threadId).flatMap(Self.words)
    }

    private func streamingReply(in threadId: String) -> StreamingReply? {
        streaming[threadId]?.last { $0.isShown(in: details[threadId]) && run($0.runId, in: threadId)?.inBackground != true }
    }

    public func streamingText(ofRun runId: String, in threadId: String) -> String? {
        streaming[threadId]?.first { $0.runId == runId }.flatMap(Self.words)
    }

    private static func words(of reply: StreamingReply) -> String? {
        let text = reply.text
        return text.isEmpty ? nil : text
    }

    public func exchange(_ messageId: String, in threadId: String) -> ChatExchange? {
        guard let detail = details[threadId] else { return nil }
        return ChatExchange(messageId, in: detail, streaming: streamingReply(in: threadId).flatMap { reply in
            Self.words(of: reply).map { (reply.runId, $0) }
        }, text: { texts[$0] })
    }

    public func refreshThreads() async {
        guard !frozen else { return }
        loadingThreads = true
        defer { loadingThreads = false }
        do {
            var collected: [ThreadSummary] = []
            var cursor: String?
            var seen = Set<String>()
            repeat {
                let page = try await api.threads(after: cursor)
                collected += page.threads
                cursor = page.nextCursor
                if let cursor, !seen.insert(cursor).inserted { throw DeviceAPIError.invalidResponse }
            } while cursor != nil
            let sorted = collected.sorted(by: Self.listOrder)
            if threads != sorted { threads = sorted }
            await loadTexts(threads.compactMap(\.titleRef))
            persist()
        } catch {
            await handle(error)
        }
    }

    @discardableResult
    public func load(_ threadId: String) async -> Bool {
        if details[threadId] != nil {
            guard await loadRecent(threadId) else { return false }
            if readWhole.contains(threadId) { return true }
        }
        return await read(threadId, afterSequence: 0)
    }

    private func loadRecent(_ threadId: String) async -> Bool {
        await read(threadId, afterSequence: HeldMessages.recentStart(details[threadId]))
    }

    private func read(_ threadId: String, afterSequence start: Int) async -> Bool {
        guard !frozen else { return false }
        let acceptedBefore = Set(accepted.filter { $0.threadId == threadId }.map(\.messageId))
        let deliveredBefore = Set(handedOver.filter { $0.share.delivered && $0.message.threadId == threadId }.map(\.id))
        do {
            var fetched = try await api.fullThread(threadId, afterSequence: start)
            let readsWhole = start == 0 || HeldMessages.changedWhatIsLeft(since: details[threadId], in: fetched)
            if readsWhole, start > 0 { fetched = try await api.fullThread(threadId) }
            await take(fetched, in: threadId, after: readsWhole ? 0 : start, acceptedBefore: acceptedBefore, deliveredBefore: deliveredBefore) { await self.loadTexts($0) }
            if readsWhole { readWhole.insert(threadId) }
            persist()
            return true
        } catch {
            await handle(error)
            return false
        }
    }

    func take(_ fetched: ThreadDetail, in threadId: String, after start: Int = 0, acceptedBefore: Set<String>, deliveredBefore: Set<String> = [], texts fetchTexts: ([String]) async -> Void) async {
        let detail = HeldMessages.keeping(details[threadId], in: fetched, after: start)
        forget(HeldMessages.gone(from: details[threadId], in: detail), leaving: detail)
        for message in detail.messages where texts[message.contentRef] == nil {
            if let sent = sentMessage(listedAs: message.messageId) { texts[message.contentRef] = sent.text }
        }
        if streaming[threadId]?.contains(where: { Self.handsOver($0, to: detail) }) == true {
            await fetchTexts(detail.messages.map(\.contentRef))
        }
        let arrived = handedOver.compactMap { shared in
            detail.messages.first { $0.messageId == shared.message.listedId }.map { (shared: shared, contentRef: $0.contentRef) }
        }
        if !arrived.isEmpty { await fetchTexts(arrived.map(\.contentRef)) }
        for (shared, contentRef) in arrived { keepPictures(of: shared, listedAs: contentRef) }
        hold(detail, in: threadId)
        dropHandedOver(deliveredBefore.union(arrived.map(\.shared.id)))
        for reply in streaming[threadId] ?? [] where Self.handsOver(reply, to: detail) {
            StreamingLog.cleared(runId: reply.runId, ownRunListed: detail.runs.contains { $0.runId == reply.runId }, runs: detail.runs.count, characters: reply.text.count)
            dropStreaming(reply.runId, in: threadId)
        }
        if accepted.contains(where: { acceptedBefore.contains($0.messageId) }) {
            accepted.removeAll { acceptedBefore.contains($0.messageId) }
        }
        if let index = threads.firstIndex(where: { $0.threadId == threadId }), threads[index] != detail.thread {
            threads[index] = detail.thread
        }
        await fetchTexts(detail.messages.map(\.contentRef) + [detail.thread.titleRef].compactMap { $0 })
    }

    private func keepPictures(of shared: HandedOverMessage, listedAs contentRef: String) {
        guard let text = texts[contentRef] else { return }
        let sent = MessageAttachments.shown(shared.message.text).attachments
        let listed = MessageAttachments.shown(text).attachments
        guard sent.count == listed.count else { return }
        for (local, real) in zip(sent, listed) {
            if let picture = shared.pictures[local.ref] { attachmentImages.keep(picture, for: real.ref) }
        }
    }

    private func forget(_ gone: [ThreadMessage], leaving detail: ThreadDetail) {
        guard !gone.isEmpty else { return }
        let runs = Set(gone.compactMap(\.runId)).subtracting(detail.messages.compactMap(\.runId))
        for message in gone {
            let attached = Set(texts[message.contentRef].map { MessageAttachments.shown($0).attachments.map(\.ref) } ?? [])
            attachmentImages.forget(where: attached.contains)
            for ref in attached { fileStages[ref] = nil }
            texts[message.contentRef] = nil
        }
        let files = Set(gone.flatMap { $0.files.map(\.fileId) }).subtracting(detail.messages.flatMap { $0.files.map(\.fileId) })
        for fileId in files { LocalFileName.remove(fileId: fileId) }
        for runId in runs {
            dropStreaming(runId, in: detail.thread.threadId)
            executions[runId] = nil
            executionShownThrough[runId] = nil
            executionsLoadedAfterEnd.remove(runId)
            roundSummaries[runId] = nil
            taskTrees[runId] = nil
            stepImages.forget { $0.hasPrefix("\(runId)#") }
        }
    }

    private func hold(_ detail: ThreadDetail, in threadId: String) {
        let held = details[threadId]
        guard held != detail else { return }
        details[threadId] = detail
        guard let held else { return }
        let ended = Set(held.runs.filter(\.hasEnded).map(\.runId))
        if detail.runs.contains(where: { $0.hasEnded && !ended.contains($0.runId) }) { onRunEnded?() }
    }

    func dropStreaming(_ runId: String, in threadId: String) {
        let left = streaming[threadId]?.filter { $0.runId != runId } ?? []
        streaming[threadId] = left.isEmpty ? nil : left
    }

    func stream(_ reply: StreamingReply, in threadId: String) {
        if let position = streaming[threadId]?.firstIndex(where: { $0.runId == reply.runId }) {
            streaming[threadId]?[position] = reply
        } else {
            streaming[threadId, default: []].append(reply)
        }
    }

    private func sentMessage(listedAs messageId: String) -> OutgoingMessage? {
        accepted.first { $0.listedId == messageId }
            ?? sending.values.first { $0.listedId == messageId }
            ?? queued.first { $0.message.listedId == messageId }?.message
            ?? handedOver.first { $0.message.listedId == messageId && !$0.share.hasFiles }?.message
    }

    private func reload(_ threadId: String) async {
        guard threadLoads.begin(threadId) else { return }
        while true {
            guard await loadRecent(threadId) else {
                threadLoads.cancel(threadId)
                return
            }
            if !threadLoads.finish(threadId) { return }
        }
    }

    private func refreshThreadList() async {
        guard listLoads.begin(true) else { return }
        while true {
            await refreshThreads()
            if !listLoads.finish(true) { return }
        }
    }

    public func run(_ runId: String, in threadId: String) -> ThreadRunSummary? {
        guard let position = transcriptIndex(in: threadId).position(ofRun: runId) else { return nil }
        return details[threadId]?.runs[position]
    }

    public func tryAgain(_ runId: String, in threadId: String, by start: @Sendable (_ threadId: String, _ runId: String) async throws -> Void) async throws {
        guard startedAgain[runId] == nil else { return }
        startedAgain[runId] = Date()
        defer { startedAgain[runId] = nil }
        do {
            try await start(threadId, runId)
        } catch {
            await load(threadId)
            throw error
        }
        await load(threadId)
    }

    public var finishedToday: [BackgroundWork.Matter] {
        #if DEBUG
        let now = demoNow ?? serverNow
        #else
        let now = serverNow
        #endif
        return backgroundWork?.finishedToday(now: now, calendar: .current) ?? []
    }

    func placeWords(_ messageId: String, changing jobRunId: String?, in threadId: String, by place: PlaceWords) async throws {
        wordsNotMoved.remove(messageId)
        do {
            try await place(threadId, messageId, jobRunId)
        } catch {
            wordsNotMoved.insert(messageId)
            await load(threadId)
            throw error
        }
        await load(threadId)
    }

    public func ongoing(in threadId: String) -> OngoingWork {
        OngoingWork(work: backgroundWork, chat: details[threadId]?.runs ?? [], threadId: threadId)
    }

    func ongoingOutline(in threadId: String) -> OngoingOutline {
        ongoingOutlines[threadId] ?? OngoingOutline(ongoing(in: threadId))
    }

    func roundsUnderWay(in threadId: String) -> [String: Date] {
        ongoingOutline(in: threadId).underWay
    }

    func waited(forRoundsDoneSince before: [String: Date], in threadId: String, now: Date) -> TimeInterval? {
        let stillGoing = roundsUnderWay(in: threadId)
        return before
            .filter { stillGoing[$0.key] == nil && run($0.key, in: threadId)?.progress?.line == .done }
            .values.min().map { now.timeIntervalSince($0) }
    }

    func roundsFinished(since before: [String: Date], in threadId: String) -> [String] {
        let stillGoing = roundsUnderWay(in: threadId)
        return before.filter { stillGoing[$0.key] == nil }.sorted { ($0.value, $0.key) < ($1.value, $1.key) }.map(\.key)
    }

    func answers(ofRounds runIds: [String], in threadId: String) -> [FinishedAnswer] {
        guard !runIds.isEmpty else { return [] }
        let index = transcriptIndex(in: threadId)
        return runIds.compactMap { runId in
            guard let progress = run(runId, in: threadId)?.progress, progress.line == .done, let question = progress.forMessageId,
                  let position = index.firstAnswer(ofRun: runId), case let .message(answer) = index.entries[position]
            else { return nil }
            return FinishedAnswer(messageId: answer.messageId, runId: runId, question: question)
        }
    }

    func hasOpenMatter(for messageId: String) -> Bool {
        backgroundWork?.allSubthreads.contains { $0.status == .open && $0.forMessageId == messageId } ?? false
    }

    public func newestLine(in threadId: String) -> ProcessLine? {
        details[threadId]?.runs.last { !$0.inBackground }?.progress?.line
    }

    func newestState(in threadId: String) -> ProcessLine? {
        outlines[threadId]?.newestRun?.progress?.line
    }

    func phoneWaitsForYou(in threadId: String) -> Bool { Date().isWhilePhoneWaits(since: phoneLeft[threadId]) }

    func newestMotion(in threadId: String) -> String? {
        motions[threadId]
    }

    func steps(ofRun runId: String) -> [ProcessStep] {
        guard let records = executions[runId] else { return [] }
        return readings.steps(of: runId, records: records)
    }

    func modelSubstitution(for runId: String) -> ModelSubstitution? {
        guard let records = executions[runId] else { return nil }
        return readings.substitution(of: runId, records: records)
    }

    func refusal(ofRun runId: String, in threadId: String) -> RunFailure.Refusal? {
        guard run(runId, in: threadId)?.progress?.line.isFailed == true, let records = executions[runId] else { return nil }
        return readings.refusal(of: runId, records: records)
    }

    public func recalledConversations(for runId: String) -> [RecalledConversation] {
        guard let records = executions[runId] else { return [] }
        return readings.recalledConversations(of: runId, records: records)
    }

    public var browserLiveConnect: BrowserLiveConnect {
        #if DEBUG
        if let demoBrowserLive { return demoBrowserLive }
        #endif
        let api = api
        return { opening, size in try await api.browserLive(opening, size: size) }
    }

    public func stepImage(threadId: String, runId: String, sequence: Int) async -> StepImage {
        let key = "\(runId)#\(sequence)"
        if let cached = stepImages.image(key) { return .shown(cached) }
        do {
            let data = try await api.executionImage(threadId: threadId, runId: runId, sequence: sequence)
            stepImages.keep(data, for: key)
            return .shown(data)
        } catch let DeviceAPIError.server(status, _, _) where status == 404 {
            return .gone
        } catch {
            return .unreadable
        }
    }

    public func showExecution(_ runId: String, in threadId: String) async {
        guard ExecutionRefresh.needed(loaded: executions[runId] != nil, loadedAfterEnd: executionsLoadedAfterEnd.contains(runId), runStatus: run(runId, in: threadId)?.status) else { return }
        await loadExecution(runId, in: threadId)
    }

    public func loadExecution(_ runId: String, in threadId: String) async {
        guard !frozen else { return }
        guard executionLoads.begin(runId) else { return }
        while true {
            do {
                let ended = run(runId, in: threadId)?.hasEnded ?? false
                let records = try await api.executionRecords(threadId: threadId, runId: runId, known: executions[runId] ?? [])
                if executions[runId] != records { executions[runId] = records }
                if ended { executionsLoadedAfterEnd.insert(runId) }
            } catch {
                executionLoads.cancel(runId)
                await handle(error)
                return
            }
            if frozen {
                executionLoads.cancel(runId)
                return
            }
            if !executionLoads.finish(runId) { return }
        }
    }

    func apply(_ push: ExecutionPush) async {
        guard !frozen, details[push.threadId] != nil || executions[push.runId] != nil else { return }
        if let merged = ExecutionMerge.appending(push, to: executions[push.runId], shownThrough: executionShownThrough[push.runId]) {
            if executions[push.runId] != merged { executions[push.runId] = merged }
        } else {
            await loadExecution(push.runId, in: push.threadId)
            if let merged = ExecutionMerge.appending(push, to: executions[push.runId], shownThrough: push.afterSequence), executions[push.runId] != merged {
                executions[push.runId] = merged
            }
        }
        executionShownThrough[push.runId] = max(executionShownThrough[push.runId] ?? 0, push.traceSequence)
        follow(push)
    }

    private func follow(_ push: ExecutionPush) {
        guard let detail = details[push.threadId] else { return }
        guard let index = detail.runs.firstIndex(where: { $0.runId == push.runId }) else {
            if let work = backgroundWork, work.rounds.contains(where: { $0.runId == push.runId }) {
                backgroundWork = work.following(push)
                if !ThreadRunSummary.endedStates.contains(push.runStatus) { return }
            }
            Task { [weak self] in
                await self?.reload(push.threadId)
                await self?.refreshBackgroundWork()
            }
            return
        }
        let listed = detail.runs[index]
        guard push.runRevision >= listed.revision else { return }
        let current = ThreadRunSummary(runId: push.runId, revision: push.runRevision, status: push.runStatus, progress: push.progress ?? listed.progress)
        guard current != listed else { return }
        var runs = detail.runs
        runs[index] = current
        hold(ThreadDetail(thread: detail.thread, messages: detail.messages, runs: runs, nextSequence: detail.nextSequence), in: push.threadId)
        if current.hasEnded, !listed.hasEnded {
            Task { [weak self] in
                await self?.reload(push.threadId)
                await self?.refreshBackgroundWork()
            }
        }
    }

    public func loadTaskTree(_ runId: String) async -> Bool {
        guard !frozen else { return taskTrees[runId] != nil }
        do {
            let tree = try await api.taskTree(runId: runId)
            if taskTrees[runId] != tree { taskTrees[runId] = tree }
            return true
        } catch {
            return false
        }
    }

    public func loadOnlineComputer(_ subthreadId: String) async {
        guard !frozen else { return }
        do {
            let computer = try await api.onlineComputer(subthreadId: subthreadId)
            if onlineComputers[subthreadId] != computer { onlineComputers[subthreadId] = computer }
            unreadableOnlineComputers.remove(subthreadId)
        } catch {
            unreadableOnlineComputers.insert(subthreadId)
        }
    }

    public func loadRoundSummaries(_ runIds: [String]) async {
        guard !frozen else { return }
        var unique: [String] = []
        var seen: Set<String> = []
        for runId in runIds where seen.insert(runId).inserted { unique.append(runId) }
        for start in stride(from: 0, to: unique.count, by: Self.roundsPerQuery) {
            let batch = Array(unique[start..<min(start + Self.roundsPerQuery, unique.count)])
            let read = await ReadAgain.untilRead {
                guard let rounds = try? await api.rounds(runIds: batch) else { return false }
                for round in rounds where roundSummaries[round.runId] != round { roundSummaries[round.runId] = round }
                return true
            }
            guard read else { return }
        }
    }

    static let roundsPerQuery = 200

    public func refreshBackgroundWork() async {
        guard !frozen else { return }
        guard backgroundLoads.begin("work") else { return }
        while true {
            do {
                let work = try await api.backgroundWork()
                if backgroundWork != work { backgroundWork = work }
            } catch {
                backgroundLoads.cancel("work")
                return
            }
            if frozen {
                backgroundLoads.cancel("work")
                return
            }
            if !backgroundLoads.finish("work") { return }
        }
    }

    public func prefetch(_ threadId: String) {
        guard !frozen else { return }
        guard details[threadId] == nil else { return }
        Task { await load(threadId) }
    }

    private func latestRevision(of threadId: String) -> Int {
        [details[threadId]?.thread.revision, threads.first { $0.threadId == threadId }?.revision, knownRevisions[threadId]].compactMap { $0 }.max() ?? 1
    }

    public func send(_ text: String, in threadId: String, spoken: Bool = false, messageId: String = OutgoingMessage.newId()) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard !frozen else {
            #if DEBUG
            await demoSend?(trimmed)
            #endif
            return
        }
        show(trimmed, in: threadId, spoken: spoken, messageId: messageId)
        guard let message = sending[messageId] else { return }
        await outbox.enqueue(message)
        await flush()
    }

    public func show(_ text: String, attachments: [ChatAttachment] = [], requestId: String = "", in threadId: String, spoken: Bool = false, messageId: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !frozen, sending[messageId] == nil else { return }
        if attachments.isEmpty {
            guard !trimmed.isEmpty else { return }
            sending[messageId] = outgoing(trimmed, in: threadId, spoken: spoken, messageId: messageId)
        } else {
            guard preparingWork[messageId] == nil else { return }
            let early = MessageAttachments.provisional(text: trimmed, attachments: attachments)
            for (ref, data) in early.images { attachmentImages.keep(data, for: ref) }
            preparingWork[messageId] = PreparedSend(text: trimmed, attachments: attachments, requestId: requestId, spoken: spoken)
            preparing.append(OutboxItem(message: outgoing(early.text, in: threadId, spoken: spoken, messageId: messageId), state: .sending, attempts: 0, lastErrorCode: nil))
            savePreparing()
        }
        onOwnerSent?()
    }

    private func outgoing(_ text: String, in threadId: String, spoken: Bool, messageId: String) -> OutgoingMessage {
        OutgoingMessage(messageId: messageId, serverId: api.serverId(for: messageId), threadId: threadId, expectedRevision: latestRevision(of: threadId), text: text, createdAt: Date(), spoken: spoken)
    }

    public func send(_ text: String, attachments: [ChatAttachment], requestId: String, in threadId: String, spoken: Bool = false, messageId: String = OutgoingMessage.newId()) async throws {
        guard !attachments.isEmpty else {
            await send(text, in: threadId, spoken: spoken, messageId: messageId)
            return
        }
        guard !frozen else { return }
        show(text, attachments: attachments, requestId: requestId, in: threadId, spoken: spoken, messageId: messageId)
        try await prepare(messageId, firstTry: true)
    }

    public func withdrawPreparing(in threadId: String) {
        for item in preparing where item.message.threadId == threadId && item.state == .sending {
            preparingWithdrawn.insert(item.id)
            preparingTasks[item.id]?.cancel()
        }
    }

    private func prepare(_ messageId: String, firstTry: Bool = false) async throws {
        guard let work = preparingWork[messageId], let index = preparing.firstIndex(where: { $0.id == messageId }) else { return }
        guard preparingTasks[messageId] == nil else { return }
        preparingResumes[messageId]?.cancel()
        preparingResumes[messageId] = nil
        let threadId = preparing[index].message.threadId
        preparing[index].state = .sending
        preparingProblems[messageId] = nil
        let api = api
        let images = images
        let upload = Task {
            try await api.compose(text: work.text, attachments: work.attachments, requestId: work.requestId, threadId: threadId, images: images) { id, stage in
                Task { @MainActor [weak self] in self?.showStage(stage, for: id, messageId: messageId) }
            }
        }
        preparingTasks[messageId] = upload
        defer { preparingTasks[messageId] = nil }
        let outcome: Result<String, Error>
        do {
            outcome = .success(try await upload.value)
        } catch {
            outcome = .failure(error)
        }
        if preparingWithdrawn.remove(messageId) != nil {
            dropPreparing(messageId, releasing: !firstTry)
            throw CancellationError()
        }
        switch outcome {
        case let .success(composed):
            let sentImages = work.attachments.compactMap { attachment -> Data? in
                if case let .image(data, _, _) = attachment.content { data } else { nil }
            }
            let refs = MessageAttachments.shown(composed).attachments.filter { $0.kind == .image }.map(\.ref)
            if refs.count == sentImages.count {
                for (ref, data) in zip(refs, sentImages) { attachmentImages.keep(data, for: ref) }
            }
            let uploaded = work.attachments.filter { $0.place == nil }
            let finalRefs = MessageAttachments.shown(composed).attachments.map(\.ref)
            if finalRefs.count == uploaded.count {
                for (attachment, ref) in zip(uploaded, finalRefs) {
                    let local = MessageAttachments.localRefPrefix + attachment.id
                    sentFileRefs[local] = ref
                    if let stage = fileStages[local] { fileStages[ref] = stage }
                }
            }
            preparingWork[messageId] = nil
            preparingFailures[messageId] = nil
            if let shown = preparing.firstIndex(where: { $0.id == messageId }) {
                let early = preparing[shown].message
                preparing[shown].message = OutgoingMessage(messageId: messageId, serverId: early.serverId, threadId: threadId, expectedRevision: early.expectedRevision, text: composed, createdAt: early.createdAt, spoken: work.spoken)
                preparing[shown].state = .waiting
            }
            await send(composed, in: threadId, spoken: work.spoken, messageId: messageId)
            savePreparing()
            release(work)
        case let .failure(error):
            let problem = error as? ChatAttachmentProblem
            if let failed = preparing.firstIndex(where: { $0.id == messageId }) {
                preparing[failed].state = .failed
                preparing[failed].attempts += 1
            }
            if let problem, !problem.retriesByItself {
                if firstTry {
                    dropPreparing(messageId, releasing: false)
                } else {
                    preparingProblems[messageId] = problem
                }
                throw problem
            }
            scheduleResume(messageId)
        }
    }

    #if DEBUG
    func demoShow(_ upload: DemoPhotoUpload) {
        guard let data = DemoPhoto.data(.photo) else { return }
        let photo = ChatAttachment(id: "demo-photo", name: L.text("attach.photos"), content: .image(data: data, mimeType: "image/jpeg"))
        let early = MessageAttachments.provisional(text: upload.text, attachments: [photo])
        let message = OutgoingMessage(messageId: "demo-photo-message", threadId: upload.threadId, expectedRevision: 1, text: early.text, createdAt: DemoChatFixtures.now)
        for (ref, data) in early.images {
            attachmentImages.keep(data, for: ref)
            fileStages[ref] = .uploading(received: upload.received, total: upload.total)
        }
        preparingWork[message.messageId] = PreparedSend(text: upload.text, attachments: [photo], requestId: "demo-photo-request", spoken: false)
        preparing = [OutboxItem(message: message, state: upload.paused ? .failed : .sending, attempts: upload.paused ? 1 : 0, lastErrorCode: nil)]
    }
    #endif

    public func fileStatus(_ ref: String) -> ChatFileStatus? {
        let stage = fileStages[ref]
        guard ref.hasPrefix(MessageAttachments.localRefPrefix) else { return stage.map { ChatFileStatus(stage: $0, paused: false) } }
        guard let item = preparing.first(where: { $0.message.text.contains("ref=\"\(ref)\"") }) else { return stage.map { ChatFileStatus(stage: $0, paused: false) } }
        let paused = item.state == .failed && preparingWork[item.id] != nil && preparingProblems[item.id] == nil
        return ChatFileStatus(stage: stage, paused: paused)
    }

    private func showStage(_ stage: ChatFileStage, for attachmentId: String, messageId: String) {
        let local = MessageAttachments.localRefPrefix + attachmentId
        if case let .uploading(now, _) = stage {
            switch fileStages[local] {
            case let .uploading(before, _):
                if now == 0, before > 0 { return }
                if now > before { preparingFailures[messageId] = nil }
            case .done where now == 0:
                return
            default:
                break
            }
        }
        fileStages[local] = stage
        if let sent = sentFileRefs[local] { fileStages[sent] = stage }
    }

    private func scheduleResume(_ messageId: String) {
        let failures = (preparingFailures[messageId] ?? 0) + 1
        preparingFailures[messageId] = failures
        preparingResumes[messageId]?.cancel()
        preparingResumes[messageId] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.retryDelay(failures: failures)))
            guard !Task.isCancelled, let self else { return }
            preparingResumes[messageId] = nil
            try? await prepare(messageId)
        }
    }

    private func resumePreparing() {
        guard !frozen else { return }
        for item in preparing where item.state == .failed && preparingWork[item.id] != nil && preparingProblems[item.id] == nil {
            Task { [weak self] in try? await self?.prepare(item.id) }
        }
    }

    private struct SavedPreparing: Codable {
        let item: OutboxItem
        let work: PreparedSend
    }

    static let preparingStoreName = "preparing-sends.json"

    private func savePreparing() {
        let saved = preparing.compactMap { item in preparingWork[item.id].map { SavedPreparing(item: item, work: $0) } }
        try? localStore.write(Self.preparingStoreName, saved.isEmpty ? nil : try? JSONEncoder().encode(saved))
    }

    private func restorePreparing() {
        guard let data = localStore.read(Self.preparingStoreName),
              let saved = try? JSONDecoder().decode([SavedPreparing].self, from: data)
        else { return }
        for entry in saved where preparingWork[entry.item.id] == nil {
            var item = entry.item
            item.state = .failed
            preparingWork[item.id] = files.map(entry.work.found) ?? entry.work
            preparing.append(item)
        }
    }

    private func pruneShelf() {
        let kept = drafts.attachmentIds.union(preparingWork.values.flatMap { $0.attachments.map(\.id) })
        files?.prune(keeping: kept)
    }

    private func release(_ work: PreparedSend) {
        for attachment in work.attachments where attachment.file != nil || attachment.keptOriginal {
            files?.release(attachment.id)
        }
    }

    private func dropPreparing(_ messageId: String, releasing: Bool = true) {
        if releasing, let work = preparingWork[messageId] { release(work) }
        preparingWork[messageId] = nil
        preparingResumes[messageId]?.cancel()
        preparingResumes[messageId] = nil
        preparingFailures[messageId] = nil
        preparingProblems[messageId] = nil
        preparing.removeAll { $0.id == messageId }
        savePreparing()
    }

    private func settlePreparing(_ listed: Set<String>) {
        guard preparing.contains(where: { listed.contains($0.id) && preparingWork[$0.id] == nil }) else { return }
        preparing.removeAll { listed.contains($0.id) && preparingWork[$0.id] == nil }
    }

    public func attachmentImage(_ ref: String) async -> Data? {
        if let known = attachmentImages.image(ref) { return known }
        if ref.hasPrefix(MessageAttachments.localRefPrefix) { return waitingImage(ref) }
        guard let text = try? await api.texts(for: [ref])[ref], let data = await Data.decodedImage(from: text) else { return nil }
        attachmentImages.keep(data, for: ref)
        return data
    }

    private func waitingImage(_ ref: String) -> Data? {
        for work in preparingWork.values {
            for attachment in work.attachments where MessageAttachments.localRefPrefix + attachment.id == ref {
                if case let .image(data, _, _) = attachment.content { return data }
            }
        }
        return handedOver.lazy.compactMap { $0.pictures[ref] }.first
    }

    public func retry(_ messageId: String) async {
        if handedOver.contains(where: { $0.message.messageId == messageId }) {
            if connection != .online { events.reconnectNow() }
            onSendHandedOver?()
            return
        }
        if preparingWork[messageId] != nil {
            try? await prepare(messageId)
            return
        }
        await outbox.retry(messageId)
        if connection != .online { events.reconnectNow() }
        await flush()
    }

    public func discard(_ messageId: String) async {
        if preparingWork[messageId] != nil {
            if let running = preparingTasks[messageId] {
                preparingWithdrawn.insert(messageId)
                running.cancel()
            }
            dropPreparing(messageId)
            return
        }
        await outbox.discard(messageId)
        sending[messageId] = nil
    }

    func flush() async {
        let delivered = await deliverWaiting()
        for threadId in delivered { await reload(threadId) }
        if !delivered.isEmpty { await refreshThreadList() }
    }

    private func deliverWaiting() async -> [String] {
        guard !frozen else { return [] }
        guard !flushing else {
            flushAgain = true
            return []
        }
        flushing = true
        defer { flushing = false }
        var delivered: [String] = []
        while true {
            flushAgain = false
            let results = await outbox.flush(using: api, latestRevision: { [weak self] threadId in
                await self?.details[threadId]?.thread.revision
            }, settled: { [weak self] result in
                await self?.settle(result)
            })
            for case let .delivered(messageId, _) in results {
                guard let threadId = accepted.first(where: { $0.messageId == messageId })?.threadId, !delivered.contains(threadId) else { continue }
                delivered.append(threadId)
            }
            let deferred = results.contains(.retryLater)
            if results.contains(where: { $0.deviceRevoked }) {
                onSessionInvalid()
                return delivered
            }
            if deferred {
                scheduleRetry()
            } else {
                retryFailures = 0
                retryTask?.cancel()
                retryTask = nil
            }
            if deferred || !flushAgain { return delivered }
        }
    }

    private func settle(_ result: OutboxSendResult) {
        switch result {
        case let .delivered(messageId, revision):
            settlePreparing([messageId])
            guard let message = sending.removeValue(forKey: messageId) ?? queued.first(where: { $0.id == messageId })?.message else { return }
            accepted.append(message)
            knownRevisions[message.threadId] = max(revision, knownRevisions[message.threadId] ?? 0)
        case let .rejected(messageId, _):
            settlePreparing([messageId])
            sending[messageId] = nil
        case .retryLater:
            break
        }
    }

    private func scheduleRetry() {
        retryFailures += 1
        let delay = Self.retryDelay(failures: retryFailures)
        retryTask?.cancel()
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            await self.flush()
        }
    }

    static func retryDelay(failures: Int) -> Double {
        min(60, 2 * pow(2, Double(max(0, failures - 1))))
    }

    private func handle(_ event: DeviceStreamEvent) async {
        switch event {
        case .connected:
            connection = .online
            resumePreparing()
            onDeviceActions()
            onLooks()
            Task { [weak self] in
                guard let self else { return }
                if let shown = viewers.shown { await refreshHeld(shown) }
                await refreshBackgroundWork()
            }
            Task { [weak self] in await self?.flush() }
        case .deviceActions:
            onDeviceActions()
        case .looksChanged:
            onLooks()
        case let .actionsHeld(threadId):
            await refreshHeld(threadId)
        case let .noticesChanged(threadId):
            Task { [weak self] in
                guard let self, details[threadId] != nil else { return }
                await reload(threadId)
            }
        case .disconnected:
            connection = .connecting
        case let .thread(threadEvent):
            Task { [weak self] in
                guard let self else { return }
                async let listed: Void = refreshThreadList()
                async let worked: Void = refreshBackgroundWork()
                if details[threadEvent.threadId] != nil {
                    await reload(threadEvent.threadId)
                }
                _ = await (listed, worked)
            }
        case let .executionText(chunk):
            guard !StreamingReply(runId: chunk.runId).isSettled(in: details[chunk.threadId]) else {
                StreamingLog.received(chunk, kept: false, shown: 0, fresh: false)
                break
            }
            let existing = streaming[chunk.threadId]?.first { $0.runId == chunk.runId }
            var reply = existing ?? StreamingReply(runId: chunk.runId)
            reply.apply(chunk)
            stream(reply, in: chunk.threadId)
            StreamingLog.received(chunk, kept: true, shown: reply.text.count, fresh: existing == nil)
        case let .executionWritten(chunk):
            var text = written[chunk.itemId] ?? WrittenText(runId: chunk.runId)
            text.apply(offset: chunk.offset, chunk.text)
            written = written.filter { $0.value.runId == chunk.runId }
            written[chunk.itemId] = text
        case let .executionRecords(push):
            await apply(push)
        case let .executionChanged(threadId, runId):
            Task { [weak self] in
                guard let self else { return }
                async let worked: Void = refreshBackgroundWork()
                if details[threadId] != nil {
                    await reload(threadId)
                    await loadExecution(runId, in: threadId)
                } else if executions[runId] != nil {
                    await loadExecution(runId, in: threadId)
                }
                await worked
            }
        case .notificationDeliver, .notificationWithdraw:
            onNotification?(event)
        case .unavailable:
            break
        case .resyncRequired:
            readWhole.removeAll()
            Task { [weak self] in
                guard let self else { return }
                for threadId in details.all.keys { await load(threadId) }
                await refreshThreadList()
                await refreshBackgroundWork()
            }
        case .sessionInvalid:
            connection = .offline
            onSessionInvalid()
        }
    }

    public func localCopy(of file: MessageFile) async throws -> URL {
        let data = try await api.http.send(DeviceRequest(method: "GET", path: "files/content/\(file.fileId)"))
        return try LocalFileName.write(data, fileId: file.fileId, name: file.name, mediaType: file.mediaType)
    }

    public func openCopy(of file: MessageFile) async throws -> URL {
        let kept = LocalFileName.location(fileId: file.fileId, name: file.name, mediaType: file.mediaType)
        if FileManager.default.fileExists(atPath: kept.path) { return kept }
        return try await localCopy(of: file)
    }

    public func openSent(_ attachment: ShownAttachment) async throws -> URL {
        guard let original = attachment.original else { throw ChatSentFileError.notKept }
        let kept = LocalFileName.location(fileId: original, name: attachment.name, mediaType: "")
        if FileManager.default.fileExists(atPath: kept.path) { return kept }
        let data = try await api.http.send(DeviceRequest(method: "GET", path: "files/sent/\(original)"))
        return try LocalFileName.write(data, fileId: original, name: attachment.name, mediaType: "")
    }

    public func previewCopy(of file: MessageFile) async -> URL? {
        let kept = LocalFileName.location(fileId: file.fileId, name: file.name, mediaType: file.mediaType)
        if FileManager.default.fileExists(atPath: kept.path) { return kept }
        return try? await localCopy(of: file)
    }

    private func handle(_ error: Error) async {
        if let error = error as? DeviceAPIError, error.isRevoked {
            onSessionInvalid()
        }
    }

    private func loadTexts(_ refs: [String]) async {
        let wanted = Set(refs).subtracting(texts.all.keys)
        let underway = wanted.compactMap { textLoads[$0] }
        let missing = wanted.filter { textLoads[$0] == nil }.sorted()
        if !missing.isEmpty {
            let load = Task { await fetchTexts(missing) }
            for ref in missing { textLoads[ref] = load }
            await load.value
        }
        for load in Set(underway) { await load.value }
    }

    private func fetchTexts(_ refs: [String]) async {
        defer { for ref in refs { textLoads[ref] = nil } }
        do {
            let resolved = try await api.texts(for: refs)
            if resolved.contains(where: { texts[$0.key] != $0.value }) {
                await AnswerText.prepare(Array(resolved.values))
                texts.merge(resolved)
            }
        } catch {
            await handle(error)
        }
    }

    private func persist() {
        cacheWriter.save(ThreadCacheSnapshot.current(threads: threads, texts: texts.all, details: details.all))
    }

    static func listOrder(_ left: ThreadSummary, _ right: ThreadSummary) -> Bool {
        switch (left.pinOrder, right.pinOrder) {
        case let (l?, r?): return l < r
        case (_?, nil): return true
        case (nil, _?): return false
        default:
            if left.updatedAt != right.updatedAt { return left.updatedAt > right.updatedAt }
            return left.threadId < right.threadId
        }
    }
}

enum StreamingLog {
    #if canImport(os)
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "streaming")
    #endif

    static func received(_ chunk: ExecutionText, kept: Bool, shown: Int, fresh: Bool) {
        #if canImport(os)
        logger.notice("text run=\(chunk.runId, privacy: .public) item=\(chunk.itemId, privacy: .public) offset=\(chunk.offset) length=\(chunk.text.utf16.count) kept=\(kept) fresh=\(fresh) shown=\(shown)")
        #endif
    }

    static func cleared(runId: String, ownRunListed: Bool, runs: Int, characters: Int) {
        #if canImport(os)
        logger.notice("cleared run=\(runId, privacy: .public) ownRunListed=\(ownRunListed) runs=\(runs) characters=\(characters)")
        #endif
    }
}

struct HandedOverMessage: Equatable, Identifiable {
    let share: HandoverWaiting
    let message: OutgoingMessage
    let pictures: [String: Data]
    var id: String { share.id }
}

struct PreparedSend: Codable {
    let text: String
    let attachments: [ChatAttachment]
    let requestId: String
    let spoken: Bool

    func found(in files: ChatFileShelf) -> PreparedSend {
        PreparedSend(text: text, attachments: attachments.map(files.found), requestId: requestId, spoken: spoken)
    }
}
