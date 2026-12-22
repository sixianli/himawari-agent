import Foundation
import Synchronization

public protocol ChatFileBytes: Sendable {
    var count: Int { get }
    func read(offset: Int, length: Int) throws -> Data
}

public enum ChatFileError: Error, Equatable, Sendable {
    case sourceChanged
    case rejected
}

public struct ChatFileOnDisk: ChatFileBytes, Codable, Equatable {
    public let path: String
    public let count: Int

    public init(path: String, count: Int) {
        self.path = path
        self.count = count
    }

    public func read(offset: Int, length: Int) throws -> Data {
        guard let handle = try? FileHandle(forReadingFrom: URL(fileURLWithPath: path)) else { throw ChatFileError.sourceChanged }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: UInt64(offset))
            return try handle.read(upToCount: length) ?? Data()
        } catch {
            throw ChatFileError.sourceChanged
        }
    }
}

public struct ChatFileInMemory: ChatFileBytes, Equatable {
    public let data: Data

    public init(_ data: Data) {
        self.data = data
    }

    public var count: Int { data.count }

    public func read(offset: Int, length: Int) throws -> Data {
        guard offset >= 0, offset <= data.count else { throw ChatFileError.sourceChanged }
        let start = data.startIndex + offset
        return data.subdata(in: start..<min(data.endIndex, start + length))
    }
}

public struct ChatFileUploaded: Codable, Sendable, Equatable {
    public let ref: String
    public let original: String?
    public let name: String
    public let bytes: Int
    public let kind: String
    public let placed: Bool

    public init(ref: String, original: String?, name: String, bytes: Int, kind: String, placed: Bool) {
        self.ref = ref
        self.original = original
        self.name = name
        self.bytes = bytes
        self.kind = kind
        self.placed = placed
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ref = try container.decode(String.self, forKey: .ref)
        original = try container.decodeIfPresent(String.self, forKey: .original)
        name = try container.decode(String.self, forKey: .name)
        bytes = try container.decode(Int.self, forKey: .bytes)
        kind = try container.decode(String.self, forKey: .kind)
        placed = try container.decodeIfPresent(Bool.self, forKey: .placed) ?? false
    }

    public var attachmentKind: AttachmentKind {
        AttachmentKind(rawValue: kind) ?? .file
    }

    public func attachment(kind override: AttachmentKind? = nil, ref replaced: String? = nil) -> MessageAttachment {
        MessageAttachment(name: name, ref: replaced ?? ref, bytes: bytes, kind: override ?? attachmentKind, original: original)
    }
}

public enum ChatFileStage: Sendable, Equatable {
    case uploading(received: Int, total: Int)
    case placing(total: Int)
    case done(total: Int, placed: Bool)
}

public enum ChatFileSize {
    public static func text(_ bytes: Int) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .binary
        formatter.allowedUnits = [.useKB, .useMB, .useGB]
        return formatter.string(fromByteCount: Int64(bytes))
    }
}

public struct ChatFileShelf: Sendable {
    public let directory: URL
    private static let keptThisLaunch = Mutex<Set<String>>([])

    public init(directory: URL) {
        self.directory = directory
    }

    public static func applicationSupport() throws -> ChatFileShelf {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return ChatFileShelf(directory: base.appendingPathComponent("chat-files", isDirectory: true))
    }

    static func folderName(_ id: String) -> String {
        id.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
    }

    private func folder(_ id: String) throws -> URL {
        let folder = directory.appendingPathComponent(Self.folderName(id), isDirectory: true)
        Self.keptThisLaunch.withLock { _ = $0.insert(folder.path) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = directory
        try? url.setResourceValues(values)
        return folder
    }

    public func keep(copyOf source: URL, id: String) throws -> ChatFileOnDisk {
        let target = try folder(id).appendingPathComponent(source.lastPathComponent.isEmpty ? MessageAttachments.fallbackName : source.lastPathComponent)
        try? FileManager.default.removeItem(at: target)
        try FileManager.default.copyItem(at: source, to: target)
        let size = try FileManager.default.attributesOfItem(atPath: target.path)[.size] as? NSNumber
        return ChatFileOnDisk(path: target.path, count: size?.intValue ?? 0)
    }

    public func keep(_ data: Data, named name: String, id: String) throws -> ChatFileOnDisk {
        let target = try folder(id).appendingPathComponent(name.isEmpty ? MessageAttachments.fallbackName : name)
        try data.write(to: target, options: [.atomic])
        return ChatFileOnDisk(path: target.path, count: data.count)
    }

    public func found(_ attachment: ChatAttachment) -> ChatAttachment {
        switch attachment.content {
        case let .file(file):
            ChatAttachment(id: attachment.id, name: attachment.name, content: .file(moved(file, id: attachment.id)), originalBytes: attachment.originalBytes)
        case let .image(data, mimeType, original?):
            ChatAttachment(id: attachment.id, name: attachment.name, content: .image(data: data, mimeType: mimeType, original: moved(original, id: attachment.id)), originalBytes: attachment.originalBytes)
        case .image, .place:
            attachment
        }
    }

    private func moved(_ file: ChatFileOnDisk, id: String) -> ChatFileOnDisk {
        let here = directory.appendingPathComponent(Self.folderName(id), isDirectory: true).appendingPathComponent(URL(fileURLWithPath: file.path).lastPathComponent)
        return FileManager.default.fileExists(atPath: here.path) ? ChatFileOnDisk(path: here.path, count: file.count) : file
    }

    public func prune(keeping ids: Set<String>) {
        let wanted = Set(ids.map(Self.folderName))
        let fresh = Self.keptThisLaunch.withLock { $0 }
        for name in (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [] where !wanted.contains(name) {
            let folder = directory.appendingPathComponent(name, isDirectory: true)
            guard !fresh.contains(folder.path) else { continue }
            try? FileManager.default.removeItem(at: folder)
        }
    }

    public func release(_ id: String) {
        let folder = directory.appendingPathComponent(Self.folderName(id), isDirectory: true)
        Self.keptThisLaunch.withLock { _ = $0.remove(folder.path) }
        try? FileManager.default.removeItem(at: folder)
    }

}

extension DeviceAPI {
    static let fileHashPieceBytes = 4 * 1024 * 1024
    static let fileUploadRounds = 3

    struct FileBegun: Decodable {
        let uploadId: String
        let received: Int
        let chunkBytes: Int
    }

    func beginFile(requestId: String, threadId: String, name: String, bytes: Int, sha256: String) async throws -> FileBegun {
        struct Body: Encodable {
            let requestId: String
            let threadId: String
            let name: String
            let bytes: Int
            let sha256: String
        }
        let body = try JSONEncoder().encode(Body(requestId: requestId, threadId: threadId, name: name, bytes: bytes, sha256: sha256))
        let begun = try decode(FileBegun.self, try await http.send(DeviceRequest(method: "POST", path: "files/begin", body: body)))
        guard begun.chunkBytes > 0, (0...bytes).contains(begun.received) else { throw DeviceAPIError.invalidResponse }
        return begun
    }

    func sendFileChunk(uploadId: String, offset: Int, data: Data) async throws -> Int {
        struct Body: Encodable {
            let uploadId: String
            let offset: Int
            let data: String
        }
        struct Reply: Decodable { let received: Int }
        let body = try JSONEncoder().encode(Body(uploadId: uploadId, offset: offset, data: data.base64EncodedString()))
        return try decode(Reply.self, try await http.send(DeviceRequest(method: "POST", path: "files/chunk", body: body))).received
    }

    func completeFile(uploadId: String) async throws -> ChatFileUploaded {
        struct Body: Encodable { let uploadId: String }
        let body = try JSONEncoder().encode(Body(uploadId: uploadId))
        let done = try decode(ChatFileUploaded.self, try await http.send(DeviceRequest(method: "POST", path: "files/complete", body: body)))
        guard !done.ref.isEmpty, !done.ref.contains(where: { $0.isWhitespace || "\"<>".contains($0) }),
              done.original.map({ !$0.contains(where: { $0.isWhitespace || "\"<>".contains($0) }) }) ?? true
        else { throw DeviceAPIError.invalidResponse }
        return done
    }

    public func uploadFile(
        _ source: some ChatFileBytes,
        name: String,
        requestId: String,
        threadId: String,
        progress: @Sendable (ChatFileStage) -> Void = { _ in }
    ) async throws -> ChatFileUploaded {
        let total = source.count
        let digest = try Hashing.sha256Hex(source, pieceBytes: Self.fileHashPieceBytes)
        for _ in 0..<Self.fileUploadRounds {
            try Task.checkCancellation()
            let begun = try await beginFile(requestId: requestId, threadId: threadId, name: MessageAttachments.cleanName(name), bytes: total, sha256: digest)
            var received = begun.received
            progress(.uploading(received: received, total: total))
            var restart = false
            while received < total {
                try Task.checkCancellation()
                let piece = try source.read(offset: received, length: min(begun.chunkBytes, total - received))
                guard !piece.isEmpty else { throw ChatFileError.sourceChanged }
                do {
                    let next = try await sendFileChunk(uploadId: begun.uploadId, offset: received, data: piece)
                    guard next > received, next <= total else { throw DeviceAPIError.invalidResponse }
                    received = next
                } catch let DeviceAPIError.server(status, code, _, _) where status == 409 && code == Self.fileOffsetCode {
                    restart = true
                    break
                }
                progress(.uploading(received: received, total: total))
            }
            if restart { continue }
            progress(.placing(total: total))
            do {
                let done = try await completeFile(uploadId: begun.uploadId)
                progress(.done(total: total, placed: done.placed))
                return done
            } catch let DeviceAPIError.server(status, code, _, _) where Self.fileRetryCodes.contains(code ?? "") && (status == 409 || status == 422) {
                continue
            }
        }
        throw ChatFileError.rejected
    }

    static let fileOffsetCode = "DEVICE_FILE_UPLOAD_OFFSET"
    static let fileRetryCodes: Set<String> = ["DEVICE_FILE_UPLOAD_INCOMPLETE", "DEVICE_UPLOAD_DIGEST_MISMATCH"]
}
