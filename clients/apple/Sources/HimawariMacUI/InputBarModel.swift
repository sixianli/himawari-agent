#if os(macOS)
import AppKit
import Foundation
import HimawariChat
import HimawariCore
import Observation

@MainActor
@Observable
final class InputBarModel {
    enum Problem: Equatable {
        case tooMany
        case tooLong
        case attachmentsUnsupported
        case fileTooLarge(bytes: Int, limit: Int)
        case unreadable
        case uploadFailed
        case sendFailed
    }

    struct Asked: Equatable {
        let text: String
        let messageId: String
        let threadId: String
    }

    var draft = "" {
        didSet {
            guard draft != oldValue else { return }
            held = nil
            if !draft.isEmpty { justKept = false }
        }
    }
    private(set) var held: TypedSecret?
    private(set) var justKept = false
    var keeping: SecretToKeep?
    private(set) var pieces: [ContextPiece] = []
    private(set) var sending = false
    private(set) var loading = 0
    private(set) var problem: Problem?
    private(set) var asked: Asked?
    @ObservationIgnored private let api: DeviceAPI
    @ObservationIgnored private let chat: () -> ChatStore?
    @ObservationIgnored private let mainThread: @MainActor () async throws -> String
    @ObservationIgnored private let limits: () -> AttachmentLimits?
    @ObservationIgnored private var pendingRequestId: String?
    @ObservationIgnored private var session = 0

    init(api: DeviceAPI, chat: @escaping () -> ChatStore?, mainThread: @escaping @MainActor () async throws -> String, limits: @escaping () -> AttachmentLimits?) {
        self.api = api
        self.chat = chat
        self.mainThread = mainThread
        self.limits = limits
    }

    static let labels = ContextLabels(
        frontApp: { L.format("input.frontApp", $0.name) },
        selection: { L.format("input.selection", $0) }
    )

    func begin(with snapshot: ContextSnapshot, seesFrontmost: Bool) {
        if asked != nil { chat()?.unwatch(by: .quickInput) }
        session += 1
        sending = false
        keeping = nil
        draft = ""
        justKept = false
        problem = nil
        asked = nil
        pendingRequestId = nil
        loading = 0
        var shown = snapshot
        shown.document = nil
        pieces = ContextGathering.pieces(from: shown, seesFrontmost: seesFrontmost, labels: Self.labels, fileSize: ContextGathering.fileSize)
        if seesFrontmost, let document = snapshot.document, document.isFileURL {
            read([document], source: .document) { [weak self] read in
                guard let self else { return }
                let index = pieces.firstIndex { $0.source == .selection || $0.source == .droppedFile } ?? pieces.count
                pieces.insert(contentsOf: read, at: index)
            }
        }
    }

    func add(files urls: [URL]) {
        var files = urls.filter(\.isFileURL)
        if let limit = limits()?.perMessage, files.count > limit - pieces.count {
            files = Array(files.prefix(max(0, limit - pieces.count)))
            problem = .tooMany
        }
        guard !files.isEmpty else { return }
        read(files, source: .droppedFile) { [weak self] read in self?.add(pieces: read) }
    }

    private func read(_ files: [URL], source: ContextPieceSource, then place: @escaping @MainActor ([ContextPiece]) -> Void) {
        let started = session
        loading += 1
        Task {
            let read = await Task.detached(priority: .userInitiated) {
                files.map { ContextGathering.filePiece($0, source: source, bytes: ContextGathering.fileSize($0)) }
            }.value
            guard started == session else { return }
            loading -= 1
            place(read)
        }
    }

    func add(pieces added: [ContextPiece]) {
        let merged = ContextGathering.merge(pieces, adding: added, limit: limits()?.perMessage)
        if merged.pieces != pieces { pendingRequestId = nil }
        pieces = merged.pieces
        if merged.overflowed { problem = .tooMany }
    }

    func remove(_ pieceId: String) {
        pieces.removeAll { $0.id == pieceId }
        pendingRequestId = nil
        if problem == .tooMany { problem = nil }
    }

    var canSend: Bool {
        asked == nil && !sending && loading == 0 && (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pieces.isEmpty)
    }

    func secretKept(_ said: PasswordSaid) {
        keeping = nil
        guard let held else { return }
        draft = held.rest(of: draft, standing: HeldSecretWords.standing(said.outcome))
        justKept = true
        if !draft.isEmpty { send() }
    }

    func send(checked: Bool = false) {
        guard canSend else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        held = checked ? nil : TypedSecret.find(in: text)
        guard held == nil else {
            problem = nil
            return
        }
        let limits = limits()
        if !pieces.isEmpty {
            guard let limits else {
                problem = .attachmentsUnsupported
                return
            }
            guard pieces.count <= limits.perMessage else {
                problem = .tooMany
                return
            }
            for piece in pieces {
                let bytes: Int? = piece.fileURL == nil ? Data(piece.content.utf8).count : piece.bytes
                if let found = ChatAttachmentPlanner.fileProblem(bytes: bytes, limits: limits) {
                    problem = Self.problem(found)
                    return
                }
            }
        }
        if let limits, !MessageAttachments.fits(text: text, attachments: [], limits: limits) {
            problem = .tooLong
            return
        }
        sending = true
        problem = nil
        let requestId = pendingRequestId ?? OutgoingMessage.newId()
        pendingRequestId = requestId
        let carried = pieces
        let started = session
        Task {
            let outcome = await deliver(text: text, carried: carried, requestId: requestId, limits: limits, session: started)
            guard started == session else { return }
            sending = false
            switch outcome {
            case .sent:
                draft = ""
                pieces = []
                pendingRequestId = nil
            case let .failed(failure):
                problem = failure
            }
        }
    }

    private enum Delivery {
        case sent
        case failed(Problem)
    }

    private func deliver(text: String, carried: [ContextPiece], requestId: String, limits: AttachmentLimits?, session started: Int) async -> Delivery {
        guard started == session, let chat = chat() else { return .failed(.sendFailed) }
        let thread: String
        do {
            thread = try await mainThread()
        } catch {
            return .failed(.sendFailed)
        }
        var attachments: [MessageAttachment] = []
        if let limits, !carried.isEmpty {
            do {
                attachments = try await api.attach(carried, requestId: requestId, threadId: thread, limits: limits)
            } catch let found as ChatAttachmentProblem {
                return .failed(Self.problem(found))
            } catch ChatFileError.sourceChanged {
                return .failed(.unreadable)
            } catch {
                return .failed(.uploadFailed)
            }
            guard MessageAttachments.fits(text: text, attachments: attachments, limits: limits) else { return .failed(.tooMany) }
        }
        guard started == session else { return .failed(.sendFailed) }
        let messageId = OutgoingMessage.newId()
        asked = Asked(text: text.isEmpty ? carried.map(\.name).joined(separator: " · ") : text, messageId: messageId, threadId: thread)
        chat.watch(thread, by: .quickInput)
        await chat.load(thread)
        await chat.send(MessageAttachments.compose(text: text, attachments: attachments), in: thread, messageId: messageId)
        return .sent
    }

    static func problem(_ found: ChatAttachmentProblem) -> Problem {
        switch found {
        case let .fileTooLarge(bytes, limit): .fileTooLarge(bytes: bytes, limit: limit)
        case .fileUnreadable: .unreadable
        case .serverOutdated, .imagesUnsupported: .attachmentsUnsupported
        case .tooMany: .tooMany
        case .tooLarge: .tooLong
        case .uploadFailed, .refused: .uploadFailed
        }
    }

    func close() {
        session += 1
        sending = false
        loading = 0
        if asked != nil { chat()?.unwatch(by: .quickInput) }
    }

    @ObservationIgnored private var previewAnswer: String?

    func preview(question: String, answer: String) {
        asked = Asked(text: question, messageId: "preview", threadId: "preview")
        previewAnswer = answer
    }

    private var exchange: ChatExchange? {
        guard let asked else { return nil }
        return chat()?.exchange(asked.messageId, in: asked.threadId)
    }

    var answer: String? { previewAnswer ?? exchange?.answer }

    var runningProcess: ProcessLine? {
        guard let asked, let runId = exchange?.openRunId else { return nil }
        guard let line = chat()?.run(runId, in: asked.threadId)?.progress?.line, line.isUnderWay else { return nil }
        return line
    }

    var waits: Bool { asked != nil && answer == nil && runningProcess == nil && !queuedOffline }

    var queuedOffline: Bool {
        guard let asked, let chat = chat() else { return false }
        return chat.connection != .online && chat.queuedMessages(in: asked.threadId).contains { $0.id == asked.messageId }
    }
}
#endif
