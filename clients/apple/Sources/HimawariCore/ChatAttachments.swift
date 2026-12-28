import Foundation

public enum ChatAttachmentContent: Sendable, Equatable, Codable {
    case image(data: Data, mimeType: String, original: ChatFileOnDisk? = nil)
    case file(ChatFileOnDisk)
    case place(SharedPlace)
}

public struct ChatAttachment: Sendable, Equatable, Identifiable, Codable {
    public let id: String
    public let name: String
    public let content: ChatAttachmentContent
    public let originalBytes: Int?

    public init(id: String = OutgoingMessage.newId(), name: String, content: ChatAttachmentContent, originalBytes: Int? = nil) {
        self.id = id
        self.name = MessageAttachments.cleanName(name)
        self.content = content
        self.originalBytes = originalBytes
    }

    public var isImage: Bool {
        if case .image = content { true } else { false }
    }

    public var place: SharedPlace? {
        if case let .place(place) = content { place } else { nil }
    }

    public var file: ChatFileOnDisk? {
        if case let .file(file) = content { file } else { nil }
    }

    public var keptOriginal: Bool {
        if case .image(_, _, .some) = content { true } else { false }
    }
}

public enum ChatAttachmentProblem: Error, Equatable, Sendable {
    case serverOutdated
    case tooMany(limit: Int)
    case tooLarge
    case fileTooLarge(bytes: Int, limit: Int)
    case fileUnreadable
    case uploadFailed
    case refused
    case imagesUnsupported

    public var retriesByItself: Bool { self == .uploadFailed }
}

public struct ShownAttachment: Sendable, Equatable {
    public let name: String
    public let kind: AttachmentKind
    public let ref: String
    public let bytes: Int?
    public let original: String?

    public init(name: String, kind: AttachmentKind, ref: String = "", bytes: Int? = nil, original: String? = nil) {
        self.name = name
        self.kind = kind
        self.ref = ref
        self.bytes = bytes
        self.original = original.flatMap { $0.isEmpty ? nil : $0 }
    }
}

extension MessageAttachments {
    public static func preview(_ text: String) -> String {
        let shown = shown(text)
        let body = shown.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard body.isEmpty else { return shown.attachments.isEmpty ? shown.text : body }
        if let first = shown.attachments.first { return first.name }
        if let place = places(text).first { return place.address ?? "" }
        if let skill = NamedSkill.inMessage(text) { return skill.title }
        return shown.text
    }

    public static func shown(_ text: String) -> (text: String, attachments: [ShownAttachment]) {
        let text = NamedSkill.words(text)
        var attachments: [ShownAttachment] = []
        var kept: [String] = []
        var removed = false
        for part in text.components(separatedBy: "\n\n") {
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if let tag = parseTag(trimmed) {
                attachments.append(tag)
                removed = true
            } else if SharedPlace.parse(trimmed) != nil {
                removed = true
            } else {
                kept.append(part)
            }
        }
        guard removed else { return (text, []) }
        return (kept.joined(separator: "\n\n"), attachments)
    }

    public static func places(_ text: String) -> [SharedPlace] {
        NamedSkill.words(text)
            .components(separatedBy: "\n\n")
            .compactMap { SharedPlace.parse($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    static func parseTag(_ part: String) -> ShownAttachment? {
        guard let fields = attributes(of: "file", in: part),
              let name = fields["name"], fields["ref"] != nil,
              let kind = fields["kind"].flatMap(AttachmentKind.init(rawValue:))
        else { return nil }
        return ShownAttachment(name: name, kind: kind, ref: fields["ref"] ?? "", bytes: fields["bytes"].flatMap { Int($0) }, original: fields["original"])
    }

    static func attributes(of element: String, in part: String) -> [String: String]? {
        let opening = "<\(element) "
        guard part.hasPrefix(opening), part.hasSuffix("/>") else { return nil }
        let body = part.dropFirst(opening.count).dropLast(2)
        var fields: [String: String] = [:]
        var rest = Substring(body)
        while let equals = rest.firstIndex(of: "=") {
            let key = rest[..<equals].trimmingCharacters(in: .whitespaces)
            let afterEquals = rest.index(after: equals)
            guard afterEquals < rest.endIndex, rest[afterEquals] == "\"" else { return nil }
            let valueStart = rest.index(after: afterEquals)
            guard let close = rest[valueStart...].firstIndex(of: "\"") else { return nil }
            fields[key] = String(rest[valueStart..<close])
            rest = rest[rest.index(after: close)...]
        }
        guard rest.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        return fields
    }

    public static let localRefPrefix = "local:"

    public static func provisional(text: String, attachments chosen: [ChatAttachment]) -> (text: String, images: [String: Data]) {
        var images: [String: Data] = [:]
        let tags = chosen.compactMap { attachment -> MessageAttachment? in
            let ref = localRefPrefix + attachment.id
            switch attachment.content {
            case let .image(data, _, original):
                images[ref] = data
                return MessageAttachment(name: attachment.name, ref: ref, bytes: original?.count ?? attachment.originalBytes ?? data.count, kind: .image)
            case let .file(file):
                return MessageAttachment(name: attachment.name, ref: ref, bytes: file.count, kind: .file)
            case .place:
                return nil
            }
        }
        return (compose(text: text, attachments: tags, places: chosen.compactMap(\.place)), images)
    }

    static func cleanAttribute(_ value: String) -> String {
        let banned = Set("\"<>".unicodeScalars)
        let kept = String(String.UnicodeScalarView(value.unicodeScalars.filter { !banned.contains($0) }))
        return kept.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

public enum ChatAttachmentPlanner {
    static let dataURLPrefix = "data:image/jpeg;base64,".utf16.count
    public static let maxImagePixels = 4096

    public static func fileProblem(bytes: Int?, limits: AttachmentLimits) -> ChatAttachmentProblem? {
        guard let limit = limits.fileBytes else { return .serverOutdated }
        guard let bytes else { return .fileUnreadable }
        return bytes > limit ? .fileTooLarge(bytes: bytes, limit: limit) : nil
    }

    public static func imageBudget(_ limits: AttachmentLimits) -> Int {
        max(0, (limits.imageCharacters - dataURLPrefix) / 4 * 3)
    }
}

extension DeviceAPI {
    public func compose(
        text: String,
        attachments chosen: [ChatAttachment],
        requestId: String,
        threadId: String,
        images: ImageFitting?,
        progress: @escaping @Sendable (String, ChatFileStage) -> Void = { _, _ in }
    ) async throws -> String {
        let places = chosen.compactMap(\.place)
        let attachments = chosen.filter { $0.place == nil }
        guard !attachments.isEmpty else { return MessageAttachments.compose(text: text, attachments: [], places: places) }
        let configuration: DeviceConfiguration
        do {
            configuration = try await self.configuration()
        } catch {
            throw ChatAttachmentProblem.uploadFailed
        }
        guard let limits = configuration.attachments else { throw ChatAttachmentProblem.serverOutdated }
        guard chosen.count <= limits.perMessage else { throw ChatAttachmentProblem.tooMany(limit: limits.perMessage) }
        guard limits.imageCharacters > 0 || !attachments.contains(where: \.isImage) else { throw ChatAttachmentProblem.imagesUnsupported }
        guard MessageAttachments.fits(text: text, attachments: [], limits: limits) else { throw ChatAttachmentProblem.tooLarge }
        for file in attachments.compactMap(\.file) {
            if let problem = ChatAttachmentPlanner.fileProblem(bytes: file.count, limits: limits) { throw problem }
        }
        var pictures: [Int: PreparedPicture] = [:]
        for (index, attachment) in attachments.enumerated() {
            guard case let .image(data, _, original) = attachment.content else { continue }
            let picture = try Self.prepare(data, original: original, limits: limits, images: images)
            pictures[index] = picture
            progress(attachment.id, .uploading(received: 0, total: picture.total))
        }
        var tags: [MessageAttachment] = []
        for (index, attachment) in attachments.enumerated() {
            let fileRequestId = Self.attachmentRequestId(requestId, index: index)
            do {
                switch attachment.content {
                case let .image(data, _, _):
                    guard let picture = pictures[index] else { continue }
                    let id = attachment.id
                    tags.append(try await composeImage(
                        attachment,
                        picture: picture,
                        pickedBytes: attachment.originalBytes ?? data.count,
                        requestId: fileRequestId,
                        threadId: threadId
                    ) { stage in
                        progress(id, stage)
                    })
                case let .file(file):
                    let id = attachment.id
                    let done = try await uploadFile(file, name: attachment.name, requestId: fileRequestId, threadId: threadId) { stage in
                        progress(id, stage)
                    }
                    tags.append(done.attachment())
                case .place:
                    continue
                }
            } catch let problem as ChatAttachmentProblem {
                throw problem
            } catch is CancellationError {
                throw CancellationError()
            } catch ChatFileError.sourceChanged {
                throw ChatAttachmentProblem.fileUnreadable
            } catch ChatFileError.rejected {
                throw ChatAttachmentProblem.refused
            } catch let DeviceAPIError.server(status, _, _) where status == 415 {
                throw ChatAttachmentProblem.imagesUnsupported
            } catch let DeviceAPIError.server(status, _, _) where Self.refusesForGood(status) {
                throw ChatAttachmentProblem.refused
            } catch {
                throw ChatAttachmentProblem.uploadFailed
            }
        }
        guard MessageAttachments.fits(text: text, attachments: tags, places: places, limits: limits) else { throw ChatAttachmentProblem.tooLarge }
        return MessageAttachments.compose(text: text, attachments: tags, places: places)
    }

    static func refusesForGood(_ status: Int) -> Bool {
        (400..<500).contains(status) && status != 408 && status != 429
    }

    private struct PreparedPicture {
        let shown: Data
        let original: ChatFileOnDisk?
        var total: Int { shown.count + (original?.count ?? 0) }
    }

    private static func prepare(_ data: Data, original: ChatFileOnDisk?, limits: AttachmentLimits, images: ImageFitting?) throws -> PreparedPicture {
        guard let limit = limits.fileBytes else { throw ChatAttachmentProblem.serverOutdated }
        let kept = original.flatMap { $0.count <= limit ? $0 : nil }
        let budget = ChatAttachmentPlanner.imageBudget(limits)
        if data.count <= budget { return PreparedPicture(shown: data, original: kept) }
        guard let fitted = images?.fit(data, maxBytes: budget), fitted.data.count <= budget else { throw ChatAttachmentProblem.tooLarge }
        return PreparedPicture(shown: fitted.data, original: kept)
    }

    private func composeImage(
        _ attachment: ChatAttachment,
        picture: PreparedPicture,
        pickedBytes: Int,
        requestId: String,
        threadId: String,
        progress: @Sendable (ChatFileStage) -> Void
    ) async throws -> MessageAttachment {
        let seen = picture.shown.count
        let total = picture.total
        let shown = try await uploadImage(picture.shown, name: attachment.name, requestId: requestId, threadId: threadId) { stage in
            if case let .uploading(received, _) = stage { progress(.uploading(received: received, total: total)) }
        }
        guard let original = picture.original else {
            progress(.done(total: total, placed: true))
            return MessageAttachment(name: attachment.name, ref: shown.ref, bytes: pickedBytes, kind: .image)
        }
        let name = URL(fileURLWithPath: original.path).lastPathComponent
        let saved = try await uploadFile(original, name: name, requestId: "\(requestId)-original", threadId: threadId) { stage in
            if case let .uploading(received, _) = stage { progress(.uploading(received: seen + received, total: total)) }
        }
        progress(.done(total: total, placed: true))
        return MessageAttachment(name: attachment.name, ref: shown.ref, bytes: original.count, kind: .image, original: saved.original)
    }
}
