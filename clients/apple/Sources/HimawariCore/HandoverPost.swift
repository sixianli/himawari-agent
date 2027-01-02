import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct HandoverShare: Sendable, Equatable {
    static let lengthBytes = 4

    let id: String
    let text: String
    let attachments: [HandoverAttachment]

    enum Picture: Codable, Equatable {
        case theFile
        case bytes(Int)

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            self = (try? container.decode(Int.self)).map(Picture.bytes) ?? .theFile
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            switch self {
            case .theFile: try container.encode("file")
            case let .bytes(count): try container.encode(count)
            }
        }
    }

    struct Header: Codable {
        let shareId: String
        let text: String
        let count: Int
        var index: Int?
        var name: String?
        var fileName: String?
        var picture: Picture?
    }

    func requests() throws -> [Data] {
        try bodies().map { pieces in
            var body = Data(capacity: pieces.reduce(0) { $0 + $1.count })
            for piece in pieces { body.append(piece) }
            return body
        }
    }

    func bodies() throws -> [[Data]] {
        guard !attachments.isEmpty else {
            return [try Self.body(Header(shareId: id, text: text, count: 0), [])]
        }
        return try attachments.enumerated().map { index, attachment in
            let same = attachment.picture == attachment.file
            let header = Header(
                shareId: id,
                text: text,
                count: attachments.count,
                index: index,
                name: attachment.name,
                fileName: attachment.fileName,
                picture: attachment.picture.map { same ? .theFile : .bytes($0.count) }
            )
            return try Self.body(header, same ? [attachment.file] : [attachment.picture, attachment.file].compactMap { $0 })
        }
    }

    private static func body(_ header: Header, _ parts: [Data]) throws -> [Data] {
        let encoded = try JSONEncoder().encode(header)
        return [withUnsafeBytes(of: UInt32(encoded.count).bigEndian) { Data($0) }, encoded] + parts
    }
}

public struct HandoverPart: Sendable, Equatable {
    public let shareId: String
    public let index: Int
    public let sharedAt: Date

    public var name: String { "\(Int64((sharedAt.timeIntervalSince1970 * 1000).rounded()))-\(shareId)-\(index)" }

    init(shareId: String, index: Int, sharedAt: Date) {
        self.shareId = shareId
        self.index = index
        self.sharedAt = sharedAt
    }

    init?(name: String) {
        guard
            let first = name.firstIndex(of: "-"),
            let last = name.lastIndex(of: "-"),
            first < last,
            let milliseconds = Int64(name[..<first]),
            let index = Int(name[name.index(after: last)...])
        else { return nil }
        self.init(
            shareId: String(name[name.index(after: first)..<last]),
            index: index,
            sharedAt: Date(timeIntervalSince1970: Double(milliseconds) / 1000)
        )
    }
}

public final class HandoverOutbox: Sendable {
    static let unfinishedPrefix = "unfinished-"
    static let deliveredPrefix = "delivered-"

    let directory: URL

    public init(directory: URL) throws {
        self.directory = directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = directory
        try? url.setResourceValues(values)
    }

    func add(_ share: HandoverShare, at moment: Date) throws -> [HandoverPart] {
        do {
            return try share.bodies().enumerated().map { index, pieces in
                let part = HandoverPart(shareId: share.id, index: index, sharedAt: moment)
                try write(pieces, to: file(part))
                return part
            }
        } catch {
            remove(shareId: share.id)
            throw error
        }
    }

    private func write(_ pieces: [Data], to target: URL) throws {
        let unfinished = directory.appendingPathComponent(Self.unfinishedPrefix + target.lastPathComponent)
        defer { try? FileManager.default.removeItem(at: unfinished) }
        #if os(iOS)
        try Data().write(to: unfinished, options: [.completeFileProtectionUntilFirstUserAuthentication])
        #else
        try Data().write(to: unfinished)
        #endif
        let handle = try FileHandle(forWritingTo: unfinished)
        do {
            for piece in pieces { try handle.write(contentsOf: piece) }
            try handle.close()
        } catch {
            try? handle.close()
            throw error
        }
        try? FileManager.default.removeItem(at: target)
        try FileManager.default.moveItem(at: unfinished, to: target)
    }

    public func pending() -> [HandoverPart] {
        parts(after: "")
    }

    func delivered() -> [HandoverPart] {
        parts(after: Self.deliveredPrefix)
    }

    private func parts(after prefix: String) -> [HandoverPart] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [])
            .filter { $0.hasPrefix(prefix) }
            .compactMap { HandoverPart(name: String($0.dropFirst(prefix.count))) }
            .sorted { ($0.sharedAt, $0.shareId, $0.index) < ($1.sharedAt, $1.shareId, $1.index) }
    }

    func holds(_ part: HandoverPart) -> Bool {
        FileManager.default.fileExists(atPath: file(part).path)
    }

    func file(_ part: HandoverPart) -> URL {
        directory.appendingPathComponent(part.name)
    }

    func deliveredFile(_ part: HandoverPart) -> URL {
        directory.appendingPathComponent(Self.deliveredPrefix + part.name)
    }

    func markDelivered(_ part: HandoverPart) {
        try? FileManager.default.moveItem(at: file(part), to: deliveredFile(part))
    }

    func markDelivered(shareId: String) {
        for part in pending() where part.shareId == shareId { markDelivered(part) }
    }

    public func remove(shareId: String) {
        for part in pending() where part.shareId == shareId { try? FileManager.default.removeItem(at: file(part)) }
        for part in delivered() where part.shareId == shareId { try? FileManager.default.removeItem(at: deliveredFile(part)) }
    }

    public func removeDelivered() {
        for part in delivered() { try? FileManager.default.removeItem(at: deliveredFile(part)) }
    }
}

public enum HandoverAnswer: Sendable, Equatable {
    case kept
    case sent
    case tryAgain
    case deviceRemoved
    case refused(HandoverProblem)

    static func read(status: Int, body: Data) -> HandoverAnswer {
        do {
            _ = try DeviceHTTPClient.check(HTTPExchangeResponse(status: status, body: body))
            return status == 200 ? .sent : .kept
        } catch {
            return (error as? DeviceAPIError).map(read) ?? .tryAgain
        }
    }

    static func read(reply: Data) -> HandoverAnswer {
        struct Reply: Decodable { let state: String }
        return (try? JSONDecoder().decode(Reply.self, from: reply))?.state == "sent" ? .sent : .kept
    }

    static func read(_ error: DeviceAPIError) -> HandoverAnswer {
        guard case let .server(status, code, _) = error else { return .tryAgain }
        if error.isRevoked || code == "DEVICE_NOT_PAIRED" { return .deviceRemoved }
        if error.isPending || code == "DEVICE_SIGNATURE_CLOCK_SKEW" { return .tryAgain }
        if status == 413 { return .refused(.tooLarge) }
        if status == 404 || status == 408 || status == 429 || status >= 500 { return .tryAgain }
        return .refused(.rejected)
    }
}

public protocol HandoverTransport: Sendable {
    func upload(_ request: URLRequest, from file: URL, label: String, notBefore: Date?)
}

public final class HandoverPost: Sendable {
    static let shortestWait: TimeInterval = 15
    static let longestWait: TimeInterval = 15 * 60

    public let outbox: HandoverOutbox
    private let http: DeviceHTTPClient
    private let transport: HandoverTransport?
    private let now: @Sendable () -> Date
    private let refused: @Sendable (_ shareId: String, _ outcome: HandoverOutcome) async -> Void

    public init(
        outbox: HandoverOutbox,
        http: DeviceHTTPClient,
        transport: HandoverTransport?,
        now: @escaping @Sendable () -> Date = Date.init,
        refused: @escaping @Sendable (_ shareId: String, _ outcome: HandoverOutcome) async -> Void
    ) {
        self.outbox = outbox
        self.http = http
        self.transport = transport
        self.now = now
        self.refused = refused
    }

    func take(_ share: HandoverShare, at moment: Date) async throws -> HandoverOutcome {
        guard transport != nil else { return try await sendWhileWaiting(share) }
        let parts = try outbox.add(share, at: moment)
        do {
            for part in parts { try await start(part) }
        } catch {
            outbox.remove(shareId: share.id)
            throw error
        }
        return .handedOver
    }

    public func start(_ part: HandoverPart, notBefore: Date? = nil) async throws {
        guard let transport else { return }
        let file = outbox.file(part)
        var request = try await http.signedRequest(Self.request(try Data(contentsOf: file, options: .mappedIfSafe)))
        request.httpBody = nil
        transport.upload(request, from: file, label: part.name, notBefore: notBefore)
    }

    public func sendNow(_ part: HandoverPart) async -> Bool {
        guard let body = try? Data(contentsOf: outbox.file(part), options: .mappedIfSafe) else { return false }
        let answer: HandoverAnswer
        do {
            answer = HandoverAnswer.read(reply: try await http.send(Self.request(body)))
        } catch {
            answer = (error as? DeviceAPIError).map(HandoverAnswer.read) ?? .tryAgain
        }
        guard answer != .tryAgain else { return false }
        if outbox.holds(part) { await settle(part, answer) }
        return true
    }

    public func answered(_ label: String, status: Int?, body: Data) async {
        guard let part = HandoverPart(name: label), outbox.holds(part) else { return }
        let answer = status.map { HandoverAnswer.read(status: $0, body: body) } ?? .tryAgain
        if answer == .tryAgain { http.learnClock(from: body) }
        await settle(part, answer)
    }

    private func settle(_ part: HandoverPart, _ answer: HandoverAnswer) async {
        switch answer {
        case .kept:
            outbox.markDelivered(part)
        case .sent:
            outbox.markDelivered(shareId: part.shareId)
        case .tryAgain:
            let waited = min(Self.longestWait, max(Self.shortestWait, now().timeIntervalSince(part.sharedAt)))
            try? await start(part, notBefore: now().addingTimeInterval(waited))
        case .deviceRemoved:
            await refused(part.shareId, .deviceRemoved)
        case let .refused(problem):
            outbox.remove(shareId: part.shareId)
            await refused(part.shareId, .failed(problem))
        }
    }

    private func sendWhileWaiting(_ share: HandoverShare) async throws -> HandoverOutcome {
        for body in try share.requests() {
            do {
                _ = try await http.send(Self.request(body))
            } catch let error as DeviceAPIError {
                switch HandoverAnswer.read(error) {
                case .deviceRemoved: return .deviceRemoved
                case let .refused(problem): return .failed(problem)
                case .kept, .sent, .tryAgain: return .failed(.notSent)
                }
            }
        }
        return .handedOver
    }

    private static func request(_ body: Data) -> DeviceRequest {
        DeviceRequest(method: "POST", path: "shares", body: body, contentType: "application/octet-stream")
    }
}
