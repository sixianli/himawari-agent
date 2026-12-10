import Foundation
import HimawariCore
import Observation
#if canImport(os)
import os
#endif

public enum TranscriptItem: Identifiable, Equatable {
    case message(ThreadMessage)
    case process(runId: String)

    public static func id(ofMessage messageId: String) -> String {
        "message:\(messageId)"
    }

    public var id: String {
        switch self {
        case let .message(message): Self.id(ofMessage: message.messageId)
        case let .process(runId): "process:\(runId)"
        }
    }
}

public enum ChatConnection: Sendable, Equatable {
    case offline
    case connecting
    case online
}

@MainActor
@Observable
public final class ChatStore {
    public internal(set) var threads: [ThreadSummary] = []
    public internal(set) var texts: [String: String] = [:]
    public internal(set) var details: [String: ThreadDetail] = [:]
    public internal(set) var queued: [OutboxItem] = []
    public internal(set) var accepted: [OutgoingMessage] = []
    private var sending: [String: OutgoingMessage] = [:]
    public internal(set) var streaming: [String: StreamingReply] = [:] {
        didSet { syncStreamingRuns() }
    }
    public private(set) var streamingRuns: [String: String] = [:]
    public private(set) var streamingVisibleRuns: [String: String] = [:]
    public internal(set) var connection: ChatConnection = .offline {
        didSet {
            notice?.connectionChanged(online: connection == .online)
            onConnectionChange?(connection == .online, offlineShown)
        }
    }
    public internal(set) var offlineShown = false {
        didSet { if offlineShown != oldValue { onConnectionChange?(connection == .online, offlineShown) } }
    }
    public internal(set) var written: [String: WrittenText] = [:]
    public private(set) var loadingThreads = false
    public internal(set) var executions: [String: [ExecutionRecord]] = [:]
    public internal(set) var backgroundWork: BackgroundWork?

    @ObservationIgnored private let api: DeviceAPI
    @ObservationIgnored private let outbox: Outbox
    @ObservationIgnored private let cache: ThreadCache
    @ObservationIgnored private let cacheWriter: ThreadCacheWriter
    @ObservationIgnored private let events: DeviceEventStream
    @ObservationIgnored private let onSessionInvalid: @MainActor () -> Void
    @ObservationIgnored private let onDeviceActions: @MainActor () -> Void
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var flushing = false
    @ObservationIgnored private var flushAgain = false
    @ObservationIgnored var frozen = false
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var retryFailures = 0
    @ObservationIgnored private var createdRevisions: [String: Int] = [:]
    @ObservationIgnored private var pendingTextRefs: Set<String> = []
    @ObservationIgnored private var executionLoads = ReloadGate<String>()
    @ObservationIgnored private var executionShownThrough: [String: Int] = [:]
    @ObservationIgnored private var executionsLoadedAfterEnd: Set<String> = []
    @ObservationIgnored private var backgroundLoads = ReloadGate<String>()
    @ObservationIgnored private var threadLoads = ReloadGate<String>()
    @ObservationIgnored private var listLoads = ReloadGate<Bool>()
    @ObservationIgnored private let heartbeatSeconds: @Sendable () -> TimeInterval
    @ObservationIgnored private var watched: (threadId: String, stream: DeviceEventStream, task: Task<Void, Never>)?
    @ObservationIgnored private let answerLocale: AnswerLocale
    @ObservationIgnored private let images: ImageFitting?
    @ObservationIgnored private var attachmentImages: [String: Data] = [:]
    @ObservationIgnored private var wantedThreadId: String?
    @ObservationIgnored private var streamConnections: Int?
    @ObservationIgnored private var notice: OfflineNotice?
    @ObservationIgnored private var networkWatch: NetworkChangeWatch?
    @ObservationIgnored public var onNotification: (@MainActor (DeviceStreamEvent) -> Void)?
    @ObservationIgnored public var onConnectionChange: (@MainActor (_ online: Bool, _ offlineShown: Bool) -> Void)?

    public init(
        api: DeviceAPI,
        store: LocalStore,
        heartbeatSeconds: @escaping @Sendable () -> TimeInterval,
        answerLocale: AnswerLocale = .matching(preferredLanguages: Locale.preferredLanguages),
        onSessionInvalid: @escaping @MainActor () -> Void,
        onDeviceActions: @escaping @MainActor () -> Void = {},
        images: ImageFitting? = nil
    ) {
        self.api = api
        self.images = images
        self.heartbeatSeconds = heartbeatSeconds
        self.answerLocale = answerLocale
        outbox = Outbox(store: store)
        cache = ThreadCache(store: store)
        cacheWriter = ThreadCacheWriter(cache: cache)
        events = DeviceEventStream(http: api.http, cursors: StoredCursor(store: store), heartbeat: heartbeatSeconds)
        self.onSessionInvalid = onSessionInvalid
        self.onDeviceActions = onDeviceActions
        let snapshot = cache.load()
        threads = snapshot.threads
        texts = snapshot.texts
        details = snapshot.details
        notice = OfflineNotice { [weak self] shown in self?.offlineShown = shown }
    }

    public func start() {
        guard !frozen else { return }
        stop()
        tasks.append(Task { [weak self] in
            guard let self else { return }
            for await items in await outbox.updates() {
                queued = items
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
    }

    public func stop() {
        networkWatch = nil
        retryTask?.cancel()
        retryTask = nil
        tasks.forEach { $0.cancel() }
        tasks.removeAll()
        events.stop()
        unwatch()
    }

    public func limitStreams(to connections: Int?) {
        streamConnections = connections
        if !ExecutionStreamPolicy.allowed(streamConnections: connections) {
            closeWatchedStream()
        } else if let wantedThreadId {
            watch(wantedThreadId)
        }
    }

    public func watch(_ threadId: String) {
        guard !frozen else { return }
        wantedThreadId = threadId
        guard ExecutionStreamPolicy.allowed(streamConnections: streamConnections) else {
            if let streamConnections { StreamDiagnostics.shared.note(.notOpened(path: "threads/\(threadId)/execution-stream", streamConnections: streamConnections)) }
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

    public func unwatch() {
        wantedThreadId = nil
        closeWatchedStream()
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
        events.restartConnection()
        watched?.stream.restartConnection()
    }

    public func title(for thread: ThreadSummary) -> String? {
        thread.titleRef.flatMap { texts[$0] }
    }

    public func messages(in threadId: String) -> [ThreadMessage] {
        details[threadId]?.messages ?? []
    }

    public func queuedMessages(in threadId: String) -> [OutboxItem] {
        queued.filter { $0.message.threadId == threadId }
    }

    private func syncStreamingRuns() {
        var all: [String: String] = [:]
        var visible: [String: String] = [:]
        for (threadId, reply) in streaming {
            all[threadId] = reply.runId
            if streamingVisibleRuns[threadId] == reply.runId || !reply.text.isEmpty { visible[threadId] = reply.runId }
        }
        if all != streamingRuns { streamingRuns = all }
        if visible != streamingVisibleRuns { streamingVisibleRuns = visible }
    }

    private func isShown(runId: String?, in threadId: String) -> Bool {
        guard let runId, let run = details[threadId]?.runs.first(where: { $0.runId == runId }) else { return false }
        return !ProcessLine.terminalRunStatuses.contains(run.status)
    }

    public func showsStreaming(in threadId: String) -> Bool {
        isShown(runId: streamingVisibleRuns[threadId], in: threadId)
    }

    public func isBusy(in threadId: String) -> Bool {
        isShown(runId: streamingRuns[threadId], in: threadId) || (details[threadId]?.runs ?? []).contains(where: \.isWorking)
    }

    public func acceptedMessages(in threadId: String) -> [OutgoingMessage] {
        accepted.filter { $0.threadId == threadId }
    }

    public func awaitsReply(in threadId: String) -> Bool {
        !showsStreaming(in: threadId)
            && TranscriptLayout.awaitsReply(runs: details[threadId]?.runs ?? [], acceptedNotShown: !acceptedMessages(in: threadId).isEmpty)
    }

    public func workingRun(in threadId: String) -> ThreadRunSummary? {
        details[threadId]?.runs.last(where: \.isWorking)
    }

    public func streamingText(in threadId: String) -> String? {
        guard let reply = streaming[threadId], reply.isShown(in: details[threadId]) else { return nil }
        let text = reply.text
        return text.isEmpty ? nil : text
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
        guard !frozen else { return false }
        let acceptedBefore = Set(accepted.filter { $0.threadId == threadId }.map(\.messageId))
        do {
            let fetched = try await api.fullThread(threadId)
            let detail = HeldMessages.keeping(details[threadId], in: fetched)
            for message in detail.messages where texts[message.contentRef] == nil {
                if let sent = accepted.first(where: { $0.messageId == message.messageId }) { texts[message.contentRef] = sent.text }
            }
            if details[threadId] != detail { details[threadId] = detail }
            if accepted.contains(where: { acceptedBefore.contains($0.messageId) }) {
                accepted.removeAll { acceptedBefore.contains($0.messageId) }
            }
            if let index = threads.firstIndex(where: { $0.threadId == threadId }), threads[index] != detail.thread {
                threads[index] = detail.thread
            }
            await loadTexts(detail.messages.map(\.contentRef) + [detail.thread.titleRef].compactMap { $0 })
            if let reply = streaming[threadId], reply.isSettled(in: detail) || detail.runs.allSatisfy({ ProcessLine.terminalRunStatuses.contains($0.status) }) {
                StreamingLog.cleared(runId: reply.runId, ownRunListed: detail.runs.contains { $0.runId == reply.runId }, runs: detail.runs.count, characters: reply.text.count)
                streaming[threadId] = nil
            }
            persist()
            return true
        } catch {
            await handle(error)
            return false
        }
    }

    private func reload(_ threadId: String) async {
        guard threadLoads.begin(threadId) else { return }
        while true {
            guard await load(threadId) else {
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
        details[threadId]?.runs.first { $0.runId == runId }
    }

    public func resendableText(forRun runId: String, in threadId: String) -> String? {
        guard let owner = TranscriptLayout.resendableQuestion(of: runId, in: messages(in: threadId)),
              let text = texts[owner.contentRef], !text.isEmpty,
              !isBusy(in: threadId), acceptedMessages(in: threadId).isEmpty, queuedMessages(in: threadId).isEmpty
        else { return nil }
        return text
    }

    public func resend(run runId: String, in threadId: String) async {
        guard let text = resendableText(forRun: runId, in: threadId) else { return }
        await send(text, in: threadId)
    }

    public func processLine(for runId: String, in threadId: String) -> ProcessLine? {
        guard let run = run(runId, in: threadId) else { return nil }
        return TranscriptLayout.line(records: executions[runId], runStatus: run.status)
    }

    public func recalledConversations(for runId: String) -> [RecalledConversation] {
        RecalledConversation.used(in: executions[runId] ?? [])
    }

    public func transcript(in threadId: String) -> [TranscriptItem] {
        TranscriptLayout.entries(messages: messages(in: threadId), runs: details[threadId]?.runs ?? []).map { entry in
            switch entry {
            case let .message(message): .message(message)
            case let .process(runId): .process(runId: runId)
            }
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
                let ended = run(runId, in: threadId).map { ProcessLine.terminalRunStatuses.contains($0.status) } ?? false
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
            Task { [weak self] in await self?.reload(push.threadId) }
            return
        }
        let listed = detail.runs[index]
        guard push.runRevision > listed.revision else { return }
        var runs = detail.runs
        runs[index] = ThreadRunSummary(runId: push.runId, revision: push.runRevision, status: push.runStatus)
        details[push.threadId] = ThreadDetail(thread: detail.thread, messages: detail.messages, runs: runs, nextSequence: detail.nextSequence)
        if ProcessLine.terminalRunStatuses.contains(push.runStatus), !ProcessLine.terminalRunStatuses.contains(listed.status) {
            Task { [weak self] in
                await self?.reload(push.threadId)
                await self?.refreshBackgroundWork()
            }
        }
    }

    public func taskTree(_ runId: String) async -> BackgroundWork? {
        guard !frozen else { return nil }
        return try? await api.taskTree(runId: runId)
    }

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

    public func newThread(requestId: String) async throws -> String {
        let created: CreatedThread
        do {
            created = try await api.createThread(requestId: requestId, answerLocale: answerLocale)
        } catch {
            await handle(error)
            throw error
        }
        createdRevisions[created.threadId] = created.threadRevision
        await refreshThreads()
        return created.threadId
    }

    public func send(_ text: String, in threadId: String, spoken: Bool = false, messageId: String = OutgoingMessage.newId()) async {
        guard !frozen else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let revision = details[threadId]?.thread.revision ?? threads.first(where: { $0.threadId == threadId })?.revision ?? createdRevisions[threadId] ?? 1
        let message = OutgoingMessage(messageId: messageId, threadId: threadId, expectedRevision: revision, text: trimmed, createdAt: Date(), spoken: spoken)
        sending[messageId] = message
        await outbox.enqueue(message)
        await flush()
    }

    public func send(_ text: String, attachments: [ChatAttachment], requestId: String, in threadId: String, spoken: Bool = false, messageId: String = OutgoingMessage.newId()) async throws {
        guard !attachments.isEmpty else {
            await send(text, in: threadId, spoken: spoken, messageId: messageId)
            return
        }
        let composed = try await api.compose(
            text: text.trimmingCharacters(in: .whitespacesAndNewlines),
            attachments: attachments,
            requestId: requestId,
            images: images
        )
        let sentImages = attachments.compactMap { attachment -> Data? in
            if case let .image(data, _) = attachment.content { data } else { nil }
        }
        let refs = MessageAttachments.shown(composed).attachments.filter { $0.kind == .image }.map(\.ref)
        if refs.count == sentImages.count {
            for (ref, data) in zip(refs, sentImages) { attachmentImages[ref] = data }
        }
        await send(composed, in: threadId, spoken: spoken, messageId: messageId)
    }

    public func attachmentImage(_ ref: String) async -> Data? {
        if let known = attachmentImages[ref] { return known }
        guard let text = try? await api.texts(for: [ref])[ref], let comma = text.firstIndex(of: ","), text.hasPrefix("data:image/"),
              let data = Data(base64Encoded: String(text[text.index(after: comma)...]))
        else { return nil }
        attachmentImages[ref] = data
        return data
    }

    public func retry(_ messageId: String) async {
        await outbox.retry(messageId)
        if connection != .online { events.reconnectNow() }
        await flush()
    }

    public func discard(_ messageId: String) async {
        await outbox.discard(messageId)
    }

    func flush() async {
        guard !frozen else { return }
        guard !flushing else {
            flushAgain = true
            return
        }
        flushing = true
        defer { flushing = false }
        while true {
            flushAgain = false
            let results = await outbox.flush(using: api) { [weak self] threadId in
                await self?.details[threadId]?.thread.revision
            }
            let deferred = results.contains(.retryLater)
            if results.contains(where: { $0.deviceRevoked }) {
                onSessionInvalid()
                return
            }
            if deferred {
                scheduleRetry()
            } else {
                retryFailures = 0
                retryTask?.cancel()
                retryTask = nil
            }
            var deliveredThreads: [String] = []
            for result in results {
                switch result {
                case let .delivered(messageId, _):
                    guard let message = sending.removeValue(forKey: messageId) else { continue }
                    accepted.append(message)
                    if !deliveredThreads.contains(message.threadId) { deliveredThreads.append(message.threadId) }
                case let .rejected(messageId, _):
                    sending[messageId] = nil
                case .retryLater:
                    break
                }
            }
            for threadId in deliveredThreads { await load(threadId) }
            if results.contains(where: { if case .delivered = $0 { true } else { false } }) {
                await refreshThreads()
            }
            if deferred || !flushAgain { return }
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
            onDeviceActions()
            await flush()
            await refreshBackgroundWork()
        case .deviceActions:
            onDeviceActions()
        case .disconnected:
            connection = .connecting
        case let .thread(threadEvent):
            Task { [weak self] in
                guard let self else { return }
                if details[threadEvent.threadId] != nil {
                    await reload(threadEvent.threadId)
                }
                await refreshThreadList()
                await refreshBackgroundWork()
            }
        case let .executionText(chunk):
            guard !StreamingReply(runId: chunk.runId).isSettled(in: details[chunk.threadId]) else {
                StreamingLog.received(chunk, kept: false, shown: 0, fresh: false)
                break
            }
            let existing = streaming[chunk.threadId].flatMap { $0.runId == chunk.runId ? $0 : nil }
            var reply = existing ?? StreamingReply(runId: chunk.runId)
            reply.apply(chunk)
            streaming[chunk.threadId] = reply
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
                if details[threadId] != nil {
                    await reload(threadId)
                    await loadExecution(runId, in: threadId)
                } else if executions[runId] != nil {
                    await loadExecution(runId, in: threadId)
                }
                await refreshBackgroundWork()
            }
        case .notificationDeliver, .notificationWithdraw:
            onNotification?(event)
        case .unavailable:
            break
        case .resyncRequired:
            await refreshThreads()
            for threadId in details.keys { await load(threadId) }
            await refreshBackgroundWork()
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
        let missing = Array(Set(refs).subtracting(texts.keys).subtracting(pendingTextRefs)).sorted()
        guard !missing.isEmpty else { return }
        pendingTextRefs.formUnion(missing)
        defer { pendingTextRefs.subtract(missing) }
        do {
            let resolved = try await api.texts(for: missing)
            if resolved.contains(where: { texts[$0.key] != $0.value }) {
                await AnswerText.prepare(Array(resolved.values))
                texts.merge(resolved) { _, new in new }
            }
        } catch {
            await handle(error)
        }
    }

    private func persist() {
        cacheWriter.save(ThreadCacheSnapshot(threads: threads, texts: texts, details: details))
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
