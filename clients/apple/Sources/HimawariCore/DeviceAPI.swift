import Foundation

public struct OutgoingMessage: Codable, Sendable, Equatable, Identifiable {
    public let messageId: String
    public let threadId: String
    public var expectedRevision: Int
    public let text: String
    public let createdAt: Date
    public let spoken: Bool?
    public let serverId: String?
    public var id: String { messageId }
    public var listedId: String { serverId ?? messageId }

    public init(messageId: String = OutgoingMessage.newId(), serverId: String? = nil, threadId: String, expectedRevision: Int, text: String, createdAt: Date, spoken: Bool = false) {
        self.messageId = messageId
        self.threadId = threadId
        self.expectedRevision = expectedRevision
        self.text = text
        self.createdAt = createdAt
        self.spoken = spoken ? true : nil
        self.serverId = serverId
    }

    public static func newId() -> String {
        RandomToken.base64URL(byteCount: 16)
    }

    public static func serverId(for messageId: String, sentFrom deviceId: String) -> String {
        let digest = Hashing.sha256(Data("\(deviceId)\n\(messageId)".utf8))
        return "message:" + digest.prefix(20).map { String(format: "%02x", $0) }.joined()
    }
}

public final class DeviceAPI: Sendable {
    public let http: DeviceHTTPClient

    public init(http: DeviceHTTPClient) {
        self.http = http
    }

    public func configuration() async throws -> DeviceConfiguration {
        try decode(DeviceConfiguration.self, try await http.send(DeviceRequest(method: "GET", path: "config")))
    }

    public func models() async throws -> ChatModels {
        try decode(ChatModels.self, try await http.send(DeviceRequest(method: "GET", path: "models")))
    }

    public func modelJobs() async throws -> ModelJobs {
        try decode(ModelJobs.self, try await http.send(DeviceRequest(method: "GET", path: "models/jobs")))
    }

    public func recheckModel(_ modelRef: String) async throws -> ChatModels {
        struct Body: Encodable { let modelRef: String }
        let body = try JSONEncoder().encode(Body(modelRef: modelRef))
        return try decode(ChatModels.self, try await http.send(DeviceRequest(method: "POST", path: "models/recheck", body: body)))
    }

    public func threads(after cursor: String? = nil) async throws -> ThreadCollection {
        let query = cursor.map { [URLQueryItem(name: "after", value: $0)] } ?? []
        let data = try await http.send(DeviceRequest(method: "GET", path: "threads", query: query))
        return try decode(GatewayEnvelope<ThreadCollection>.self, data).payload
    }

    public func thread(_ threadId: String, afterSequence: Int = 0) async throws -> ThreadDetail {
        let data = try await http.send(DeviceRequest(
            method: "GET",
            path: "threads/\(threadId)",
            query: [URLQueryItem(name: "after", value: String(afterSequence)), URLQueryItem(name: "runs", value: "page")]
        ))
        return try decode(GatewayEnvelope<ThreadDetail>.self, data, dates: .custom(Self.timestamp)).payload
    }

    public static let textBatchLimit = 100

    public func execution(threadId: String, runId: String, afterSequence: Int = 0) async throws -> ExecutionPage {
        let data = try await http.send(DeviceRequest(
            method: "GET",
            path: "threads/\(threadId)/runs/\(runId)/execution",
            query: [URLQueryItem(name: "after", value: String(afterSequence))]
        ))
        do {
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .custom(Self.timestamp)
            return try decoder.decode(GatewayEnvelope<ExecutionPage>.self, from: data).payload
        } catch {
            throw DeviceAPIError.invalidResponse
        }
    }

    public func executionImage(threadId: String, runId: String, sequence: Int) async throws -> Data {
        try await http.send(DeviceRequest(
            method: "GET",
            path: "threads/\(threadId)/runs/\(runId)/execution/images/\(sequence)"
        ))
    }

    static func timestamp(_ decoder: Decoder) throws -> Date {
        let value = try decoder.singleValueContainer().decode(String.self)
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value) { return date }
        throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "timestamp"))
    }

    public static let pageLimit = 100

    public func executionRecords(threadId: String, runId: String, known: [ExecutionRecord]) async throws -> [ExecutionRecord] {
        var records = ExecutionMerge.stored(known)
        var after = records.map(\.sequence).max() ?? 0
        for _ in 0..<Self.pageLimit {
            let page = try await execution(threadId: threadId, runId: runId, afterSequence: after)
            let seen = Set(records.map(\.id))
            records += page.records.filter { !seen.contains($0.id) }
            guard let next = page.nextSequence else { return records.sorted { $0.sequence < $1.sequence } }
            guard next > after else { throw DeviceAPIError.invalidResponse }
            after = next
        }
        throw DeviceAPIError.invalidResponse
    }

    public func fullThread(_ threadId: String, afterSequence start: Int = 0) async throws -> ThreadDetail {
        var page = try await thread(threadId, afterSequence: start)
        let asked = page.thread
        var messages = page.messages
        var runs = page.runs
        var after = start
        var pages = 1
        while let next = page.nextSequence {
            guard next > after, !page.messages.isEmpty, pages < Self.pageLimit else { throw DeviceAPIError.invalidResponse }
            after = next
            pages += 1
            page = try await thread(threadId, afterSequence: next)
            let known = Set(messages.map(\.messageId))
            messages += page.messages.filter { !known.contains($0.messageId) }
            runs = runs.updated(by: page.runs)
        }
        return ThreadDetail(thread: asked, messages: messages.sorted { $0.sequence < $1.sequence }, runs: runs, nextSequence: nil)
    }

    public func texts(for refs: [String]) async throws -> [String: String] {
        var result: [String: String] = [:]
        var seen = Set<String>()
        let unique = refs.filter { seen.insert($0).inserted }
        struct Body: Encodable { let refs: [String] }
        struct Item: Decodable { let text: String }
        struct Result: Decodable {
            let items: [String: Item?]
            let deferred: [String]?
        }
        var pending = unique[...]
        while !pending.isEmpty {
            let batch = Array(pending.prefix(Self.textBatchLimit))
            pending = pending.dropFirst(batch.count)
            let data = try await http.send(DeviceRequest(method: "POST", path: "payloads/text", body: try JSONEncoder().encode(Body(refs: batch))))
            let page = try decode(Result.self, data)
            for (ref, item) in page.items {
                if let item { result[ref] = item.text }
            }
            let requested = Set(batch)
            let deferred = (page.deferred ?? []).filter { requested.contains($0) && page.items[$0] == nil }
            if deferred.count == batch.count { break }
            pending = deferred[...] + pending
        }
        return result
    }

    public func createThread(requestId: String, answerLocale: AnswerLocale) async throws -> CreatedThread {
        struct Body: Encodable {
            let requestId: String
            let answerLocale: AnswerLocale
        }
        let body = try JSONEncoder().encode(Body(requestId: requestId, answerLocale: answerLocale))
        let data = try await http.send(DeviceRequest(method: "POST", path: "threads", body: body))
        struct Head: Decodable { let type: String }
        guard try decode(Head.self, data).type == "thread.command_result" else { throw DeviceAPIError.invalidResponse }
        let payload = try decode(GatewayEnvelope<CommandResultPayload>.self, data).payload
        guard let threadId = payload.threadId else { throw DeviceAPIError.invalidResponse }
        return CreatedThread(threadId: threadId, threadRevision: payload.threadRevision)
    }

    public func serverId(for messageId: String) -> String? {
        http.currentCredentials.map { OutgoingMessage.serverId(for: messageId, sentFrom: $0.deviceId) }
    }

    public func send(_ message: OutgoingMessage) async throws -> CommandOutcome {
        struct Body: Encodable {
            let messageId: String
            let threadId: String
            let expectedRevision: Int
            let text: String
            let spoken: Bool?
        }
        let body = Body(messageId: message.messageId, threadId: message.threadId, expectedRevision: message.expectedRevision, text: message.text, spoken: message.spoken)
        let data = try await http.send(DeviceRequest(method: "POST", path: "messages", body: try JSONEncoder().encode(body)))
        return try outcome(data)
    }

    public func ingest(_ records: [PerceptionRecordUpload]) async throws -> [String: PerceptionIngestOutcome] {
        var outcomes: [String: PerceptionIngestOutcome] = [:]
        for item in try await perceive(records).outcomes where outcomes[item.id] == nil {
            guard let outcome = PerceptionIngestOutcome(rawValue: item.outcome) else { throw DeviceAPIError.invalidResponse }
            outcomes[item.id] = outcome
        }
        return outcomes
    }

    public func mainThread() async throws -> CreatedThread {
        struct Query: Encodable {
            struct Empty: Encodable {}
            let gateway = "thread-v3"
            let type = "thread.main"
            let messageId: String
            let payload = Empty()
        }
        struct Snapshot: Decodable {
            struct Payload: Decodable {
                struct Thread: Decodable {
                    let threadId: String
                    let revision: Int
                }
                let thread: Thread
            }
            let type: String
            let payload: Payload
        }
        let query = Query(messageId: "device-\(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased())")
        let snapshot = try decode(Snapshot.self, try await http.send(DeviceRequest(method: "POST", path: "gateway", body: try JSONEncoder().encode(query))))
        guard snapshot.type == "thread.main_snapshot" else { throw DeviceAPIError.invalidResponse }
        return CreatedThread(threadId: snapshot.payload.thread.threadId, threadRevision: snapshot.payload.thread.revision)
    }

    func outcome(_ data: Data) throws -> CommandOutcome {
        struct Head: Decodable { let type: String }
        let head = try decode(Head.self, data)
        switch head.type {
        case "thread.command_result":
            let payload = try decode(GatewayEnvelope<CommandResultPayload>.self, data).payload
            return .accepted(threadRevision: payload.threadRevision, replayed: payload.replayed)
        case "thread.conflict":
            let payload = try decode(GatewayEnvelope<ConflictPayload>.self, data).payload
            return .conflict(reasonCode: payload.reasonCode, latest: payload.latest)
        default:
            throw DeviceAPIError.invalidResponse
        }
    }

    func decode<T: Decodable>(_ type: T.Type, _ data: Data, dates: JSONDecoder.DateDecodingStrategy = .deferredToDate) throws -> T {
        do {
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = dates
            return try decoder.decode(type, from: data)
        } catch {
            throw DeviceAPIError.invalidResponse
        }
    }
}
