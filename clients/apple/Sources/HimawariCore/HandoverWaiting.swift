import Foundation

public struct HandoverWaiting: Sendable, Equatable, Identifiable {
    public let id: String
    public let sharedAt: Date
    public let text: String
    public let pictureRefs: [Int: String]
    public let hasFiles: Bool
    public let delivered: Bool

    public var messageId: String { Self.messageId(ofShare: id) }

    public static func messageId(ofShare shareId: String) -> String {
        "\(shareId)-message"
    }
}

extension HandoverOutbox {
    private struct Stored {
        let header: HandoverShare.Header
        let bytesAfterHeader: Int
    }

    public func waiting() -> [HandoverWaiting] {
        let pending = pending()
        let unsent = Set(pending.map(\.shareId))
        return Dictionary(grouping: pending + delivered(), by: \.shareId)
            .compactMap { id, parts in waiting(id, parts, delivered: !unsent.contains(id)) }
            .sorted { ($0.sharedAt, $0.id) < ($1.sharedAt, $1.id) }
    }

    private func waiting(_ id: String, _ parts: [HandoverPart], delivered: Bool) -> HandoverWaiting? {
        let stored = Dictionary(parts.compactMap { part in read(part).map { (part.index, $0) } }, uniquingKeysWith: { first, _ in first })
            .sorted { $0.key < $1.key }
        guard let first = stored.first, let sharedAt = parts.first?.sharedAt, stored.count >= max(1, first.value.header.count) else { return nil }
        var pictureRefs: [Int: String] = [:]
        let attachments: [MessageAttachment] = first.value.header.count == 0 ? [] : stored.map { index, item -> MessageAttachment in
            let ref = "\(MessageAttachments.localRefPrefix)\(id)-\(index)"
            var bytes = item.bytesAfterHeader
            if case let .bytes(count) = item.header.picture { bytes -= count }
            guard item.header.picture != nil else {
                return MessageAttachment(name: item.header.fileName ?? "", ref: ref, bytes: bytes, kind: .file)
            }
            pictureRefs[index] = ref
            return MessageAttachment(name: item.header.name ?? "", ref: ref, bytes: bytes, kind: .image)
        }
        return HandoverWaiting(
            id: id,
            sharedAt: sharedAt,
            text: MessageAttachments.compose(text: first.value.header.text, attachments: attachments),
            pictureRefs: pictureRefs,
            hasFiles: !attachments.isEmpty,
            delivered: delivered
        )
    }

    public func pictures(of share: HandoverWaiting) -> [String: Data] {
        var pictures: [String: Data] = [:]
        for part in pending() + delivered() where part.shareId == share.id {
            guard let ref = share.pictureRefs[part.index], let picture = picture(part) else { continue }
            pictures[ref] = picture
        }
        return pictures
    }

    private func read(_ part: HandoverPart) -> Stored? {
        opened(part) { handle in
            guard let header = Self.header(handle) else { return nil }
            let end = try handle.seekToEnd()
            return Stored(header: header.value, bytesAfterHeader: Int(end) - header.end)
        }
    }

    private func picture(_ part: HandoverPart) -> Data? {
        opened(part) { handle in
            guard let header = Self.header(handle) else { return nil }
            switch header.value.picture {
            case nil: return nil
            case .theFile: return try handle.readToEnd()
            case let .bytes(count): return try handle.read(upToCount: count)
            }
        }
    }

    private func opened<T>(_ part: HandoverPart, _ read: (FileHandle) throws -> T?) -> T? {
        guard let handle = (try? FileHandle(forReadingFrom: file(part))) ?? (try? FileHandle(forReadingFrom: deliveredFile(part))) else { return nil }
        defer { try? handle.close() }
        return try? read(handle)
    }

    private static func header(_ handle: FileHandle) -> (value: HandoverShare.Header, end: Int)? {
        guard let size = try? handle.read(upToCount: HandoverShare.lengthBytes), size.count == HandoverShare.lengthBytes else { return nil }
        let length = size.reduce(0) { $0 << 8 | Int($1) }
        guard let bytes = try? handle.read(upToCount: length), bytes.count == length,
              let value = try? JSONDecoder().decode(HandoverShare.Header.self, from: bytes) else { return nil }
        return (value, HandoverShare.lengthBytes + length)
    }
}

#if canImport(Darwin)
extension HandoverOutbox {
    public func changes() -> AsyncStream<Void> {
        let (stream, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        continuation.yield()
        let descriptor = open(directory.path, O_EVTONLY)
        guard descriptor >= 0 else { return stream }
        nonisolated(unsafe) let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: .write, queue: .global(qos: .userInitiated))
        source.setEventHandler { continuation.yield() }
        source.setCancelHandler { close(descriptor) }
        continuation.onTermination = { _ in source.cancel() }
        source.resume()
        return stream
    }
}
#endif
