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

public enum HandoverEntry: String, Sendable, CaseIterable {
    case share
    case safari

    public var captureSource: String {
        switch self {
        case .share: "share_extension"
        case .safari: "safari_extension"
        }
    }
}

public enum HandoverContent: Sendable, Equatable {
    case page(url: String, title: String?, text: String?)
    case link(url: String, title: String?)
    case text(String)
    case image(data: Data, mimeType: String, name: String?)
    case file(Data, name: String)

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

    public static func file(at url: URL) throws -> HandoverContent {
        guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { throw HandoverPlanError.empty }
        return .file(try Data(contentsOf: url, options: .alwaysMapped), name: url.lastPathComponent)
    }

    public static func page(from results: [String: Any]) -> HandoverContent? {
        guard let url = results["url"] as? String, let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(),
              ["http", "https"].contains(scheme) else { return nil }
        let title = (results["title"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let text = (results["text"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return .page(url: url, title: title, text: text)
    }
}

public struct Handover: Sendable, Equatable, Identifiable {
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

    var messageText: String {
        ([request].compactMap { $0 } + contents.compactMap(\.writtenAddress)).joined(separator: "\n")
    }
}

public enum HandoverProblem: String, Sendable, Equatable {
    case tooLarge
    case tooMany
    case serverOutdated
    case rejected
    case notSent
}

public enum HandoverOutcome: Sendable, Equatable {
    case handedOver
    case entryOff(HandoverEntry)
    case deviceRemoved
    case failed(HandoverProblem)
}

extension HandoverOutcome {
    public var keepsWhatWasRead: Bool {
        switch self {
        case .handedOver: true
        case .entryOff, .deviceRemoved, .failed: false
        }
    }
}

public struct HandoverAttachment: Sendable, Equatable {
    public let name: String
    public let fileName: String
    public let picture: Data?
    public let file: Data
}

public enum HandoverPlanner {
    public static let nameScalars = 40
    static let nameBytes = 255

    public static func attachment(_ content: HandoverContent, limits: AttachmentLimits, images: ImageFitting? = nil) throws -> HandoverAttachment? {
        guard let limit = limits.fileBytes else { throw HandoverPlanError.serverOutdated }
        let name = clipped(displayName(content))
        let text: String
        switch content {
        case let .image(data, mimeType, original):
            let shown = try picture(data, budget: ChatAttachmentPlanner.imageBudget(limits), images: images)
            let fileName = clipped(original ?? LocalFileName.make(name, mediaType: mimeType))
            return HandoverAttachment(name: name, fileName: fileName, picture: shown, file: data.count <= limit ? data : shown)
        case let .page(url, title, body):
            let head = [title, url].compactMap { $0.flatMap { $0.isEmpty ? nil : $0 } }.joined(separator: "\n")
            text = body.flatMap { $0.isEmpty ? nil : $0 }.map { head + "\n\n" + $0 } ?? head
        case .link:
            return nil
        case let .text(body):
            text = body
        case let .file(data, _):
            guard !data.isEmpty else { throw HandoverPlanError.empty }
            guard data.count <= limit else { throw HandoverPlanError.tooLarge }
            return HandoverAttachment(name: name, fileName: name, picture: nil, file: data)
        }
        let data = Data(text.utf8)
        guard data.count <= limit else { throw HandoverPlanError.tooLarge }
        let fileName = URL(fileURLWithPath: name).pathExtension.isEmpty ? clipped(name + ".txt") : name
        return HandoverAttachment(name: fileName, fileName: fileName, picture: nil, file: data)
    }

    static func picture(_ data: Data, budget: Int, images: ImageFitting?) throws -> Data {
        if data.count <= budget { return data }
        guard let fitted = images?.fit(data, maxBytes: budget)?.data, fitted.count <= budget else { throw HandoverPlanError.tooLarge }
        return fitted
    }

    static func displayName(_ content: HandoverContent) -> String {
        switch content {
        case let .image(_, _, name): return name ?? "image"
        case let .file(_, name): return name
        case .page, .link: return content.title ?? content.host ?? "page"
        case let .text(text):
            let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
            return TextBudget.scalarPrefix(line.trimmingCharacters(in: .whitespaces), limit: nameScalars)
        }
    }

    static func clipped(_ name: String) -> String {
        guard name.utf8.count > nameBytes else { return name }
        let ending = (name as NSString).pathExtension
        let suffix = ending.isEmpty || ending.utf8.count > nameScalars ? "" : "." + ending
        var stem = String(name.dropLast(suffix.count))
        while stem.utf8.count + suffix.utf8.count > nameBytes { stem.removeLast() }
        return stem + suffix
    }
}

public enum HandoverPlanError: Error, Sendable {
    case tooLarge
    case tooMany
    case empty
    case serverOutdated

    var problem: HandoverProblem {
        switch self {
        case .tooLarge: .tooLarge
        case .tooMany: .tooMany
        case .empty: .rejected
        case .serverOutdated: .serverOutdated
        }
    }
}

public protocol ImageFitting: Sendable {
    func fit(_ data: Data, maxBytes: Int) -> (data: Data, mimeType: String)?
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

public struct HandoverLimits: Sendable {
    static let name = "handover-limits"

    private let store: LocalStore

    public init(store: LocalStore) {
        self.store = store
    }

    public func read() -> AttachmentLimits? {
        store.read(Self.name).flatMap { try? JSONDecoder().decode(AttachmentLimits.self, from: $0) }
    }

    public func remember(_ limits: AttachmentLimits) {
        guard read() != limits, let data = try? JSONEncoder().encode(limits) else { return }
        try? store.write(Self.name, data)
    }
}

public final class HandoverDesk: Sendable {
    public let store: LocalStore
    private let api: DeviceAPI
    private let post: HandoverPost
    private let images: ImageFitting?
    private let now: @Sendable () -> Date

    public init(store: LocalStore, api: DeviceAPI, post: HandoverPost, images: ImageFitting? = nil, now: @escaping @Sendable () -> Date = Date.init) {
        self.store = store
        self.api = api
        self.post = post
        self.images = images
        self.now = now
    }

    public var settings: HandoverSettings { HandoverSettings.load(from: store) }
    public var knownLimits: AttachmentLimits? { HandoverLimits(store: store).read() }

    public func phrases(for contents: [HandoverContent]) -> [String] {
        HandoverPhrases(store: store).recent(for: contents)
    }

    @discardableResult
    public func askLimits() async -> AttachmentLimits? {
        guard let limits = try? await api.configuration().attachments else { return nil }
        HandoverLimits(store: store).remember(limits)
        return limits
    }

    public func prepare(_ contents: [HandoverContent]) -> Task<[HandoverAttachment], Error> {
        Task.detached(priority: .userInitiated) { [self] in
            var known = knownLimits
            if known == nil { known = await askLimits() }
            guard let limits = known else { throw URLError(.notConnectedToInternet) }
            guard !contents.isEmpty else { throw HandoverPlanError.empty }
            guard contents.count <= limits.perMessage else { throw HandoverPlanError.tooMany }
            return try contents.compactMap { try HandoverPlanner.attachment($0, limits: limits, images: images) }
        }
    }

    public func hand(_ handover: Handover, prepared: Task<[HandoverAttachment], Error>? = nil) async -> HandoverOutcome {
        var settings = settings
        guard settings.isOn(handover.entry) else { return .entryOff(handover.entry) }
        if handover.entry == .safari, settings.safariUsedAt == nil {
            settings.safariUsedAt = now()
            try? settings.save(to: store)
        }
        do {
            let attachments = try await (prepared ?? prepare(handover.contents)).value
            let text = handover.messageText
            if let limits = knownLimits, !MessageAttachments.fits(text: text, attachments: [], limits: limits) { return .failed(.tooLarge) }
            let outcome = try await post.take(HandoverShare(id: handover.id, text: text, attachments: attachments), at: handover.createdAt)
            if outcome.keepsWhatWasRead { HandoverPhrases(store: store).remember(handover, at: now()) }
            return outcome
        } catch let error as HandoverPlanError {
            return .failed(error.problem)
        } catch {
            return .failed(.notSent)
        }
    }
}
