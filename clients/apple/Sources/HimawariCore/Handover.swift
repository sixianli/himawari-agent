import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum TextBudget {
    public static func scalarPrefix(_ text: String, limit: Int) -> String {
        guard text.unicodeScalars.count > limit else { return text }
        var count = 0
        var kept = String.UnicodeScalarView()
        for character in text {
            let size = character.unicodeScalars.count
            if count + size > limit { break }
            kept.append(contentsOf: character.unicodeScalars)
            count += size
        }
        return String(kept)
    }

    public static func utf16Prefix(_ text: String, limit: Int) -> String {
        guard text.utf16.count > limit else { return text }
        var end = text.startIndex
        var used = 0
        for index in text.indices {
            let size = text[index].utf16.count
            if used + size > limit { break }
            used += size
            end = text.index(after: index)
        }
        return String(text[..<end])
    }
}

public enum HandoverEntry: String, Codable, Sendable, CaseIterable {
    case share
    case safari

    public var captureSource: String {
        switch self {
        case .share: "share_extension"
        case .safari: "safari_extension"
        }
    }
}

public enum HandoverContent: Codable, Sendable, Equatable {
    case page(url: String, title: String?, text: String?)
    case link(url: String, title: String?)
    case text(String)
    case image(data: Data, mimeType: String, name: String?)
    case file(id: String, name: String, bytes: Int)

    public var host: String? {
        switch self {
        case let .page(url, _, _), let .link(url, _): URL(string: url)?.host
        case .text, .image, .file: nil
        }
    }

    public var title: String? {
        switch self {
        case let .page(_, title, _), let .link(_, title): title.flatMap { $0.isEmpty ? nil : $0 }
        case .text, .image, .file: nil
        }
    }

    var writtenAddress: String? {
        if case let .link(url, _) = self { url } else { nil }
    }

    public static func page(from results: [String: Any]) -> HandoverContent? {
        guard let url = results["url"] as? String, let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(),
              ["http", "https"].contains(scheme) else { return nil }
        let title = (results["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let text = (results["text"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return .page(url: url, title: title, text: text)
    }
}

public struct Handover: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let entry: HandoverEntry
    public let contents: [HandoverContent]
    public let request: String?
    public let createdAt: Date

    public init(
        id: String = Handover.newId(),
        entry: HandoverEntry,
        contents: [HandoverContent],
        request: String?,
        createdAt: Date
    ) {
        self.id = id
        self.entry = entry
        self.contents = contents
        let trimmed = request?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.request = (trimmed?.isEmpty ?? true) ? nil : trimmed
        self.createdAt = createdAt
    }

    public static func newId() -> String {
        RandomToken.base64URL(byteCount: 18)
    }

    var messageId: String { "\(id)-message" }
    var messageText: String {
        ([request].compactMap { $0 } + contents.compactMap(\.writtenAddress)).joined(separator: "\n")
    }
    func attachmentRequestId(_ index: Int) -> String { "\(id)-attachment-\(index)" }
}

public enum HandoverProblem: String, Codable, Sendable, Equatable {
    case tooLarge
    case tooMany
    case serverOutdated
    case rejected
    case notSent
}

public enum HandoverOutcome: Sendable, Equatable {
    case delivered
    case queued
    case entryOff(HandoverEntry)
    case deviceRemoved
    case failed(HandoverProblem)
}

extension HandoverOutcome {
    public var keepsWhatWasRead: Bool {
        switch self {
        case .delivered, .queued: true
        case .entryOff, .deviceRemoved, .failed: false
        }
    }
}

public enum HandoverAttachment: Sendable, Equatable {
    case image(Data, name: String)
    case file(Data, name: String)
    case kept(ChatFileOnDisk, name: String)
}

public struct HandoverFiles: Sendable {
    public static let abandonedAfter: TimeInterval = 24 * 60 * 60

    private let shelf: ChatFileShelf

    public init(directory: URL) {
        shelf = ChatFileShelf(directory: directory)
    }

    public func keep(copyOf source: URL) throws -> HandoverContent {
        guard try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { throw ChatFileError.rejected }
        let id = Handover.newId()
        do {
            let kept = try shelf.keep(copyOf: source, id: id)
            return .file(id: id, name: URL(fileURLWithPath: kept.path).lastPathComponent, bytes: kept.count)
        } catch {
            shelf.release(id)
            throw error
        }
    }

    func kept(_ id: String, name: String, bytes: Int) -> ChatFileOnDisk? {
        let path = folder(id).appendingPathComponent(name).path
        return FileManager.default.fileExists(atPath: path) ? ChatFileOnDisk(path: path, count: bytes) : nil
    }

    public func release(_ contents: [HandoverContent]) {
        for case let .file(id, _, _) in contents { shelf.release(id) }
    }

    public func releaseAbandoned(keeping waiting: [Handover], at moment: Date) {
        let wanted = Set(waiting.flatMap(\.contents).compactMap { content -> String? in
            if case let .file(id, _, _) = content { ChatFileShelf.folderName(id) } else { nil }
        })
        for name in (try? FileManager.default.contentsOfDirectory(atPath: shelf.directory.path)) ?? [] where !wanted.contains(name) {
            let changed = (try? FileManager.default.attributesOfItem(atPath: folder(name).path))?[.modificationDate] as? Date
            if let changed, moment.timeIntervalSince(changed) > Self.abandonedAfter { shelf.release(name) }
        }
    }

    private func folder(_ id: String) -> URL {
        shelf.directory.appendingPathComponent(ChatFileShelf.folderName(id), isDirectory: true)
    }
}

public enum HandoverPlanner {
    public static let nameScalars = 40

    public static func attachment(_ content: HandoverContent, limits: AttachmentLimits, files: HandoverFiles? = nil) throws -> HandoverAttachment? {
        let name = displayName(content)
        let text: String
        switch content {
        case let .image(data, _, _):
            guard data.count <= ChatAttachmentPlanner.imageBudget(limits) else { throw HandoverPlanError.tooLarge }
            return .image(data, name: name)
        case let .page(url, title, body):
            let head = [title, url].compactMap { $0.flatMap { $0.isEmpty ? nil : $0 } }.joined(separator: "\n")
            text = body.flatMap { $0.isEmpty ? nil : $0 }.map { head + "\n\n" + $0 } ?? head
        case .link:
            return nil
        case let .text(body):
            text = body
        case let .file(id, _, bytes):
            guard let limit = limits.fileBytes else { throw HandoverPlanError.serverOutdated }
            guard bytes <= limit else { throw HandoverPlanError.tooLarge }
            guard let kept = files?.kept(id, name: name, bytes: bytes) else { throw ChatFileError.sourceChanged }
            return .kept(kept, name: name)
        }
        let data = Data(text.utf8)
        guard let limit = limits.fileBytes else { throw HandoverPlanError.serverOutdated }
        guard data.count <= limit else { throw HandoverPlanError.tooLarge }
        return .file(data, name: URL(fileURLWithPath: name).pathExtension.isEmpty ? name + ".txt" : name)
    }

    static func displayName(_ content: HandoverContent) -> String {
        switch content {
        case let .image(_, _, name): return name ?? "image"
        case let .file(_, name, _): return name
        case .page, .link: return content.title ?? content.host ?? "page"
        case let .text(text):
            let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
            return TextBudget.scalarPrefix(line.trimmingCharacters(in: .whitespaces), limit: nameScalars)
        }
    }
}

public enum HandoverPlanError: Error, Sendable {
    case tooLarge
    case serverOutdated

    var problem: HandoverProblem {
        switch self {
        case .tooLarge: .tooLarge
        case .serverOutdated: .serverOutdated
        }
    }
}

public protocol ImageFitting: Sendable {
    func fit(_ data: Data, maxBytes: Int) -> (data: Data, mimeType: String)?
}

public final class HandoverCourier: Sendable {
    public static let maximumConflictRetries = 3

    private let api: DeviceAPI
    private let images: ImageFitting?
    private let files: HandoverFiles?

    public init(api: DeviceAPI, images: ImageFitting? = nil, files: HandoverFiles? = nil) {
        self.api = api
        self.images = images
        self.files = files
    }

    func release(_ contents: [HandoverContent]) {
        files?.release(contents)
    }

    func fitted(_ content: HandoverContent, limits: AttachmentLimits) -> HandoverContent {
        let budget = ChatAttachmentPlanner.imageBudget(limits)
        guard
            case let .image(data, _, name) = content,
            let images,
            data.count > budget,
            let fitted = images.fit(data, maxBytes: budget)
        else { return content }
        return .image(data: fitted.data, mimeType: fitted.mimeType, name: name)
    }

    public func limits() async -> AttachmentLimits? {
        try? await api.configuration().attachments
    }

    public func deliver(_ handover: Handover) async -> HandoverOutcome {
        do {
            guard let limits = try await api.configuration().attachments else { return .failed(.serverOutdated) }
            let text = handover.messageText
            guard !handover.contents.isEmpty else { return .failed(.rejected) }
            guard handover.contents.count <= limits.perMessage else { return .failed(.tooMany) }
            guard MessageAttachments.fits(text: text, attachments: [], limits: limits) else { return .failed(.tooLarge) }
            let planned = try handover.contents.map { try HandoverPlanner.attachment(fitted($0, limits: limits), limits: limits, files: files) }
            let main = try await api.mainThread()
            var tags: [MessageAttachment] = []
            for (index, attachment) in planned.enumerated() {
                guard let attachment else { continue }
                tags.append(try await upload(attachment, of: handover, at: index, threadId: main.threadId, limits: limits))
            }
            guard MessageAttachments.fits(text: text, attachments: tags, limits: limits) else { return .failed(.tooLarge) }
            var message = OutgoingMessage(
                messageId: handover.messageId,
                threadId: main.threadId,
                expectedRevision: main.threadRevision,
                text: MessageAttachments.compose(text: text, attachments: tags),
                createdAt: handover.createdAt
            )
            for _ in 0...Self.maximumConflictRetries {
                switch try await api.send(message) {
                case .accepted:
                    return .delivered
                case let .conflict(_, latest):
                    let revision: Int
                    if let latest { revision = latest.revision } else { revision = try await api.mainThread().threadRevision }
                    guard revision != message.expectedRevision else { return .failed(.rejected) }
                    message.expectedRevision = revision
                }
            }
            return .failed(.rejected)
        } catch let error as HandoverPlanError {
            return .failed(error.problem)
        } catch let error as DeviceAPIError {
            return Self.outcome(error)
        } catch is ChatFileError {
            return .failed(.rejected)
        } catch {
            return .queued
        }
    }

    func upload(_ attachment: HandoverAttachment, of handover: Handover, at index: Int, threadId: String, limits: AttachmentLimits) async throws -> MessageAttachment {
        let requestId = handover.attachmentRequestId(index)
        switch attachment {
        case let .file(data, name):
            return try await api.uploadFile(ChatFileInMemory(data), name: name, requestId: requestId, threadId: threadId).attachment()
        case let .kept(file, name):
            return try await api.uploadFile(file, name: name, requestId: requestId, threadId: threadId).attachment()
        case let .image(shown, name):
            let ref = try await api.uploadImage(shown, name: name, requestId: requestId, threadId: threadId).ref
            guard case let .image(data, mimeType, originalName) = handover.contents[index] else {
                return MessageAttachment(name: name, ref: ref, bytes: 0, kind: .image)
            }
            guard let limit = limits.fileBytes, data.count <= limit else {
                return MessageAttachment(name: name, ref: ref, bytes: data.count, kind: .image)
            }
            let fileName = originalName ?? LocalFileName.make(name, mediaType: mimeType)
            let saved = try await api.uploadFile(ChatFileInMemory(data), name: fileName, requestId: "\(requestId)-original", threadId: threadId)
            return MessageAttachment(name: name, ref: ref, bytes: data.count, kind: .image, original: saved.original)
        }
    }

    static func outcome(_ error: DeviceAPIError) -> HandoverOutcome {
        switch error {
        case .invalidResponse:
            return .queued
        case let .server(status, code, _):
            if error.isRevoked || code == "DEVICE_NOT_PAIRED" { return .deviceRemoved }
            if code == "DEVICE_UPLOAD_TOO_LARGE" { return .failed(.tooLarge) }
            if status == 429 || status >= 500 || status == 408 { return .queued }
            if code == "DEVICE_SIGNATURE_CLOCK_SKEW" || error.isPending { return .queued }
            return .failed(.rejected)
        }
    }
}

public final class HandoverQueue: @unchecked Sendable {
    private let store: LocalStore
    public static let prefix = "handover-item-"

    public init(store: LocalStore) {
        self.store = store
    }

    public func pending() -> [Handover] {
        store.names()
            .filter { $0.hasPrefix(Self.prefix) }
            .compactMap { name in store.read(name).flatMap { try? JSONDecoder().decode(Handover.self, from: $0) } }
            .sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }

    public func add(_ handover: Handover) throws {
        try store.write(Self.prefix + handover.id, try JSONEncoder().encode(handover))
    }

    public func remove(_ id: String) throws {
        try store.write(Self.prefix + id, nil)
    }

    public func drain(using courier: HandoverCourier) async -> [String: HandoverOutcome] {
        var results: [String: HandoverOutcome] = [:]
        for handover in pending() {
            let outcome = await courier.deliver(handover)
            results[handover.id] = outcome
            switch outcome {
            case .queued, .failed(.serverOutdated): continue
            case .deviceRemoved: return results
            default:
                try? remove(handover.id)
                courier.release(handover.contents)
            }
        }
        return results
    }
}

public struct HandoverSettings: Codable, Sendable, Equatable {
    public var shareOn: Bool
    public var safariOn: Bool
    public var safariUsedAt: Date?

    public init(shareOn: Bool = true, safariOn: Bool = true, safariUsedAt: Date? = nil) {
        self.shareOn = shareOn
        self.safariOn = safariOn
        self.safariUsedAt = safariUsedAt
    }

    public func isOn(_ entry: HandoverEntry) -> Bool {
        switch entry {
        case .share: shareOn
        case .safari: safariOn
        }
    }

    public mutating func set(_ entry: HandoverEntry, on: Bool) {
        switch entry {
        case .share: shareOn = on
        case .safari: safariOn = on
        }
    }

    static let name = "handover-settings"

    public static func load(from store: LocalStore) -> HandoverSettings {
        store.read(name).flatMap { try? JSONDecoder().decode(HandoverSettings.self, from: $0) } ?? HandoverSettings()
    }

    public func save(to store: LocalStore) throws {
        try store.write(Self.name, try JSONEncoder().encode(self))
    }
}

public enum HandoverEntryState: Sendable, Equatable {
    case on
    case off
    case notSetUp
}

extension HandoverSettings {
    public func state(_ entry: HandoverEntry) -> HandoverEntryState {
        if !isOn(entry) { return .off }
        if entry == .safari, safariUsedAt == nil { return .notSetUp }
        return .on
    }
}

public final class HandoverDesk: @unchecked Sendable {
    public let store: LocalStore
    public let queue: HandoverQueue
    private let courier: HandoverCourier
    private let now: @Sendable () -> Date

    private let queuesOffline: Bool

    public init(store: LocalStore, courier: HandoverCourier, queuesOffline: Bool = true, now: @escaping @Sendable () -> Date = Date.init) {
        self.store = store
        self.queue = HandoverQueue(store: store)
        self.courier = courier
        self.queuesOffline = queuesOffline
        self.now = now
    }

    public var settings: HandoverSettings { HandoverSettings.load(from: store) }

    public func phrases(for contents: [HandoverContent]) -> [String] {
        HandoverPhrases(store: store).recent(for: contents)
    }

    public func discard(_ contents: [HandoverContent]) {
        courier.release(contents)
    }

    public func limits() async -> AttachmentLimits? {
        await courier.limits()
    }

    public func hand(_ handover: Handover) async -> HandoverOutcome {
        var settings = settings
        guard settings.isOn(handover.entry) else {
            discard(handover.contents)
            return .entryOff(handover.entry)
        }
        if handover.entry == .safari, settings.safariUsedAt == nil {
            settings.safariUsedAt = now()
            try? settings.save(to: store)
        }
        _ = await queue.drain(using: courier)
        let outcome = await courier.deliver(handover)
        if outcome == .queued {
            guard queuesOffline else {
                discard(handover.contents)
                return .failed(.notSent)
            }
            do { try queue.add(handover) } catch {
                discard(handover.contents)
                return .failed(.rejected)
            }
        } else {
            discard(handover.contents)
        }
        if outcome.keepsWhatWasRead { HandoverPhrases(store: store).remember(handover, at: now()) }
        return outcome
    }
}
