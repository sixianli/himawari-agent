import Foundation

public enum DeviceKind: String, Codable, Sendable {
    case iphone
    case watch
    case mac
    case unrecognized
}

public enum ReleaseChannel: String, Codable, Sendable, CaseIterable {
    case direct
    case testflight
    case appStore = "app_store"
    case macDirect = "mac_direct"
    case unrecognized
}

public enum PairedDeviceStatus: String, Codable, Sendable {
    case pending
    case active
    case revoked
    case unrecognized
}

public struct PairedDeviceInfo: Codable, Sendable, Equatable {
    public let id: String
    public let revision: Int
    public let kind: DeviceKind
    public let name: String
    public let releaseChannel: ReleaseChannel
    public let status: PairedDeviceStatus
}

public struct DeviceLimit: Codable, Sendable, Equatable, Identifiable {
    public let key: String
    public let unit: String
    public let value: Int64
    public let defaultValue: Int64
    public let onExceed: String
    public var id: String { key }
}

public struct AttachmentLimits: Codable, Sendable, Equatable {
    public let imageCharacters: Int
    public let perMessage: Int
    public let messageCharacters: Int
    public let fileBytes: Int?
    public let chunkBytes: Int?

    public init(imageCharacters: Int, perMessage: Int, messageCharacters: Int, fileBytes: Int?, chunkBytes: Int?) {
        self.imageCharacters = imageCharacters
        self.perMessage = perMessage
        self.messageCharacters = messageCharacters
        self.fileBytes = fileBytes
        self.chunkBytes = chunkBytes
    }
}

public struct PerceptionSenseSwitch: Codable, Sendable, Equatable {
    public let sense: String
    public let enabled: Bool
}

public struct PerceptionSummary: Codable, Sendable, Equatable {
    public let recordTextCharacters: Int?
    public let recordTypes: [String: PerceptionTypeRule]?
    public let state: String?
    public let pausedUntil: String?
    public let senses: [PerceptionSenseSwitch]?
    public let retentionDays: [String: Int]?
    public let mirrorKinds: [String: [String: PerceptionFieldRule]]?
    public let healthFallbackDays: Int?

    public init(
        recordTextCharacters: Int? = nil,
        recordTypes: [String: PerceptionTypeRule]? = nil,
        state: String? = nil,
        pausedUntil: String? = nil,
        senses: [PerceptionSenseSwitch]? = nil,
        retentionDays: [String: Int]? = nil,
        mirrorKinds: [String: [String: PerceptionFieldRule]]? = nil,
        healthFallbackDays: Int? = nil
    ) {
        self.recordTextCharacters = recordTextCharacters
        self.recordTypes = recordTypes
        self.state = state
        self.pausedUntil = pausedUntil
        self.senses = senses
        self.retentionDays = retentionDays
        self.mirrorKinds = mirrorKinds
        self.healthFallbackDays = healthFallbackDays
    }
}

public struct ChatModel: Codable, Sendable, Equatable, Identifiable {
    public struct Price: Codable, Sendable, Equatable {
        public let input: Double
        public let output: Double

        public init(input: Double, output: Double) {
            self.input = input
            self.output = output
        }
    }

    public struct Unavailable: Codable, Sendable, Equatable {
        public let provider: String
        public let reason: ModelRefusal
        public let httpStatus: Int
        public let detail: String
        public let foundAt: String
        public let checkedAt: String

        public init(provider: String, reason: ModelRefusal, httpStatus: Int, detail: String, foundAt: String, checkedAt: String) {
            self.provider = provider
            self.reason = reason
            self.httpStatus = httpStatus
            self.detail = detail
            self.foundAt = foundAt
            self.checkedAt = checkedAt
        }

        public var foundDate: Date? { ModelRefusal.date(foundAt) }
        public var checkedDate: Date? { ModelRefusal.date(checkedAt) }
        public var link: URL? { ModelRefusal.link(in: detail) }
    }

    public let ref: String
    public let name: String
    public let provider: String
    public let thinkingLevels: [String]
    public var automatic: Bool? = nil
    public var price: Price? = nil
    public var unavailable: Unavailable? = nil

    public var id: String { ref }

    public init(ref: String, name: String, provider: String, thinkingLevels: [String], automatic: Bool? = nil, price: Price? = nil, unavailable: Unavailable? = nil) {
        self.ref = ref
        self.name = name
        self.provider = provider
        self.thinkingLevels = thinkingLevels
        self.automatic = automatic
        self.price = price
        self.unavailable = unavailable
    }

    private static let thinkingOrder = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]

    public var canSetThinking: Bool { thinkingLevels.contains { $0 != "off" } }

    public func closestThinkingLevel(to wanted: String?) -> String? {
        guard canSetThinking, let wanted else { return nil }
        if thinkingLevels.contains(wanted) { return wanted }
        let known = Self.thinkingOrder.filter(thinkingLevels.contains)
        let notAbove = Self.thinkingOrder.prefix { $0 != wanted }
        return known.last(where: notAbove.contains) ?? known.first
    }
}

public struct ChatModels: Codable, Sendable, Equatable {
    public let defaultRef: String
    public let options: [ChatModel]

    public init(defaultRef: String, options: [ChatModel]) {
        self.defaultRef = defaultRef
        self.options = options
    }

    public struct Group: Sendable, Equatable {
        public let provider: String?
        public let models: [ChatModel]
    }

    public var usable: [ChatModel] { options.filter { $0.unavailable == nil } }

    public var usableGroups: [Group] { Self.grouped(usable) }

    public func found(_ query: String, name: (ChatModel) -> String) -> [Group] {
        let words = query.split(whereSeparator: \.isWhitespace).map { Self.plain(String($0)) }.filter { !$0.isEmpty }
        guard !words.isEmpty else { return [] }
        let hits = options.filter { model in
            let fields = [name(model), model.name, model.provider].map(Self.plain)
            return words.allSatisfy { word in fields.contains { $0.contains(word) } }
        }
        return Self.grouped(hits.filter { $0.unavailable == nil } + hits.filter { $0.unavailable != nil })
    }

    private static func plain(_ text: String) -> String {
        String(text.precomposedStringWithCompatibilityMapping.lowercased().filter { $0.isLetter || $0.isNumber })
    }

    private static func grouped(_ models: [ChatModel]) -> [Group] {
        func provider(_ model: ChatModel) -> String? { model.automatic == true ? nil : model.provider }
        var order: [String?] = models.contains { $0.automatic == true } ? [nil] : []
        for model in models where !order.contains(provider(model)) { order.append(provider(model)) }
        return order.map { name in Group(provider: name, models: models.filter { provider($0) == name }) }
    }

    public var refusedByProvider: [(provider: String, models: [ChatModel])] {
        var order: [String] = []
        var grouped: [String: [ChatModel]] = [:]
        for model in options {
            guard let refused = model.unavailable else { continue }
            if grouped[refused.provider] == nil { order.append(refused.provider) }
            grouped[refused.provider, default: []].append(model)
        }
        return order.map { ($0, grouped[$0] ?? []) }
    }
}

public struct ModelJobs: Codable, Sendable, Equatable {
    public struct Automatic: Codable, Sendable, Equatable {
        public let name: String?

        public init(name: String?) {
            self.name = name
        }
    }

    public struct Standing: Codable, Sendable, Equatable {
        public let name: String
        public let passed: Int
        public let medianMs: Double

        public init(name: String, passed: Int, medianMs: Double) {
            self.name = name
            self.passed = passed
            self.medianMs = medianMs
        }
    }

    public struct Exam: Codable, Sendable, Equatable {
        public let questions: Int
        public let finishedAt: String
        public let reason: String
        public let standings: [Standing]

        public init(questions: Int, finishedAt: String, reason: String, standings: [Standing]) {
            self.questions = questions
            self.finishedAt = finishedAt
            self.reason = reason
            self.standings = standings
        }

        public var finishedDate: Date? { ModelRefusal.date(finishedAt) }
    }

    public struct Job: Codable, Sendable, Equatable, Identifiable {
        public let job: String
        public let name: String?
        public let exam: Exam?

        public init(job: String, name: String? = nil, exam: Exam? = nil) {
            self.job = job
            self.name = name
            self.exam = exam
        }

        public var id: String { job }
    }

    public let automatic: Automatic
    public let jobs: [Job]

    public init(automatic: Automatic, jobs: [Job]) {
        self.automatic = automatic
        self.jobs = jobs
    }
}

public enum ModelRefusal: String, Codable, Sendable, Equatable {
    case keyRejected = "key_rejected"
    case quotaExceeded = "quota_exceeded"
    case refused
    case gone

    public init(from decoder: any Decoder) throws {
        self = ModelRefusal(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .refused
    }

    static func date(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    static func link(in detail: String) -> URL? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
        let range = NSRange(detail.startIndex..., in: detail)
        return detector.matches(in: detail, range: range)
            .compactMap(\.url)
            .first { $0.scheme == "https" }
    }
}

public struct DeviceConfiguration: Codable, Sendable, Equatable {
    public let heartbeatSeconds: Int
    public let connectionMaxSeconds: Int
    public let signatureToleranceSeconds: Int
    public let limits: [DeviceLimit]
    public let streamConnections: Int?
    public let attachments: AttachmentLimits?
    public let perception: PerceptionSummary?
    public var chatModels: ChatModels? = nil
    public var voiceCalls: Bool? = nil

    public var acceptsChatAttachments: Bool { attachments != nil }

    public func limit(_ key: String) -> Int64? {
        limits.first { $0.key == key }?.value
    }
}

public enum ThreadStatus: String, Codable, Sendable {
    case active
    case archived
    case trashed
    case deletionPending = "deletion_pending"
    case deletedVerified = "deleted_verified"
}

public struct ThreadSummary: Codable, Sendable, Equatable, Identifiable {
    public let threadId: String
    public let revision: Int
    public let status: ThreadStatus
    public let titleRef: String?
    public let pinOrder: Int?
    public let answerLocale: String
    public let messageWatermark: Int
    public let removalRevision: Int?
    public let createdAt: String
    public let updatedAt: String
    public var id: String { threadId }
}

public enum MessageRole: String, Codable, Sendable {
    case owner
    case agent
    case system
}

public enum MessageStatus: String, Codable, Sendable {
    case committed
    case partial
    case failed
}

public struct MessageFile: Codable, Sendable, Equatable, Identifiable {
    public let fileId: String
    public let name: String
    public let kind: OwnerFile.Kind
    public let mediaType: String
    public let sizeBytes: Int
    public let version: Int
    public var id: String { fileId }

    public init(fileId: String, name: String, kind: OwnerFile.Kind, mediaType: String, sizeBytes: Int, version: Int = 1) {
        self.fileId = fileId
        self.name = name
        self.kind = kind
        self.mediaType = mediaType
        self.sizeBytes = sizeBytes
        self.version = version
    }

    private enum CodingKeys: String, CodingKey {
        case fileId, name, kind, mediaType, sizeBytes, version
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        fileId = try container.decode(String.self, forKey: .fileId)
        name = try container.decode(String.self, forKey: .name)
        kind = try container.decode(OwnerFile.Kind.self, forKey: .kind)
        mediaType = try container.decode(String.self, forKey: .mediaType)
        sizeBytes = try container.decode(Int.self, forKey: .sizeBytes)
        version = try container.decodeIfPresent(Int.self, forKey: .version) ?? 1
    }

    public var hasEarlierVersions: Bool { version > 1 }

    public var playsInWebView: Bool { kind == .web && mediaType.lowercased().hasPrefix("text/html") }
}

extension OwnerFile.Kind: Encodable {
    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

public struct ThreadMessage: Codable, Sendable, Equatable, Identifiable {
    public let messageId: String
    public let sequence: Int
    public let role: MessageRole
    public let contentRef: String
    public let status: MessageStatus
    public let turnId: String?
    public let runId: String?
    public let committedAt: String
    public var options: MessageOptions? = nil
    public var chosenFrom: ChosenOption? = nil
    public var spoken = false
    public var call: MessageCall? = nil
    public var saidInMainChat = false
    public var moved: MovedWords? = nil
    public var files: [MessageFile] = []
    public var memoryNotices: [MemoryNotice] = []
    public var letters: [MessageLetter] = []
    public var projects: [String] = []
    public var skillNotices: [SkillNotice] = []
    public var soulNotices: [SoulNotice] = []
    public var fromChatApp: String? = nil
    public var sentToChatApp: String? = nil
    public var owedNotices: [OwedNotice] = []
    public var answersBelow: Bool? = nil
    public var waitNotices: [WaitNotice] = []
    public var id: String { messageId }
}

public struct MovedWords: Codable, Sendable, Equatable {
    public enum Direction: String, Codable, Sendable {
        case toMain = "to_main"
        case fromProject = "from_project"
    }

    public let direction: Direction
    public let projectId: String
    public let project: String
}

public struct MessageLetter: Codable, Sendable, Equatable, Identifiable {
    public let mailId: String
    public let sender: MailboxMail.Sender
    public var id: String { mailId }

    public init(mailId: String, sender: MailboxMail.Sender) {
        self.mailId = mailId
        self.sender = sender
    }
}

public struct SkillNotice: Codable, Sendable, Equatable, Identifiable {
    public let name: String
    public let title: String
    public let version: Int
    public var id: String { name }

    public init(name: String, title: String, version: Int) {
        self.name = name
        self.title = title
        self.version = version
    }
}

public struct MemoryNotice: Codable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Codable, Sendable {
        case dream
        case cascade
        case imported = "import"
    }

    public let batchId: String
    public let batchIds: [String]
    public let kind: Kind
    public let stored: Int
    public let changed: Int
    public let trashed: Int
    public let unsure: Int
    public let stale: Int
    public var id: String { batchId }

    public init(
        batchId: String,
        batchIds: [String]? = nil,
        kind: Kind,
        stored: Int = 0,
        changed: Int,
        trashed: Int,
        unsure: Int,
        stale: Int
    ) {
        self.batchId = batchId
        self.batchIds = batchIds.flatMap { $0.isEmpty ? nil : $0 } ?? [batchId]
        self.kind = kind
        self.stored = stored
        self.changed = changed
        self.trashed = trashed
        self.unsure = unsure
        self.stale = stale
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            batchId: try container.decode(String.self, forKey: .batchId),
            batchIds: try container.decodeIfPresent([String].self, forKey: .batchIds),
            kind: try container.decode(Kind.self, forKey: .kind),
            stored: try container.decodeIfPresent(Int.self, forKey: .stored) ?? 0,
            changed: try container.decode(Int.self, forKey: .changed),
            trashed: try container.decode(Int.self, forKey: .trashed),
            unsure: try container.decode(Int.self, forKey: .unsure),
            stale: try container.decode(Int.self, forKey: .stale)
        )
    }
}

public struct OwedNotice: Codable, Sendable, Equatable, Identifiable {
    public let itemId: String
    public let missing: String
    public var id: String { itemId }

    public init(itemId: String, missing: String) {
        self.itemId = itemId
        self.missing = missing
    }
}

public struct WaitNotice: Codable, Sendable, Equatable, Identifiable {
    public let itemId: String
    public let tool: String
    public var id: String { itemId }

    public init(itemId: String, tool: String) {
        self.itemId = itemId
        self.tool = tool
    }
}

extension ThreadMessage {
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        messageId = try container.decode(String.self, forKey: .messageId)
        sequence = try container.decode(Int.self, forKey: .sequence)
        role = try container.decode(MessageRole.self, forKey: .role)
        contentRef = try container.decode(String.self, forKey: .contentRef)
        status = try container.decode(MessageStatus.self, forKey: .status)
        turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
        runId = try container.decodeIfPresent(String.self, forKey: .runId)
        committedAt = try container.decode(String.self, forKey: .committedAt)
        options = try? container.decodeIfPresent(MessageOptions.self, forKey: .options)
        chosenFrom = try? container.decodeIfPresent(ChosenOption.self, forKey: .chosenFrom)
        spoken = (try? container.decodeIfPresent(Bool.self, forKey: .spoken)) ?? false
        call = try? container.decodeIfPresent(MessageCall.self, forKey: .call)
        saidInMainChat = (try? container.decodeIfPresent(Bool.self, forKey: .saidInMainChat)) ?? false
        moved = try? container.decodeIfPresent(MovedWords.self, forKey: .moved)
        files = (try? container.decodeIfPresent([MessageFile].self, forKey: .files)) ?? []
        memoryNotices = (try? container.decodeIfPresent([MemoryNotice].self, forKey: .memoryNotices)) ?? []
        letters = (try? container.decodeIfPresent([MessageLetter].self, forKey: .letters)) ?? []
        projects = (try? container.decodeIfPresent([String].self, forKey: .projects)) ?? []
        skillNotices = (try? container.decodeIfPresent([SkillNotice].self, forKey: .skillNotices)) ?? []
        soulNotices = (try? container.decodeIfPresent([SoulNotice].self, forKey: .soulNotices)) ?? []
        fromChatApp = try? container.decodeIfPresent(String.self, forKey: .fromChatApp)
        sentToChatApp = try? container.decodeIfPresent(String.self, forKey: .sentToChatApp)
        owedNotices = (try? container.decodeIfPresent([OwedNotice].self, forKey: .owedNotices)) ?? []
        answersBelow = try? container.decodeIfPresent(Bool.self, forKey: .answersBelow)
        waitNotices = (try? container.decodeIfPresent([WaitNotice].self, forKey: .waitNotices)) ?? []
    }
}

public struct MessageCall: Codable, Sendable, Equatable {
    public enum Ending: Sendable, Equatable {
        case saidHere
        case stoppedReading
    }

    public let callId: String
    public let cut: Bool
    public let lastWordsRef: String?

    public init(callId: String, cut: Bool = false, lastWordsRef: String? = nil) {
        self.callId = callId
        self.cut = cut
        self.lastWordsRef = lastWordsRef
    }

    public var ending: Ending? {
        guard cut else { return nil }
        return lastWordsRef == nil ? .saidHere : .stoppedReading
    }
}

public struct ChosenOption: Codable, Sendable, Equatable {
    public let setId: String
    public let optionId: String
}

public struct MessageOptions: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable {
        case open
        case chosen
        case stale

        public init(from decoder: any Decoder) throws {
            self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .stale
        }
    }

    public struct Action: Codable, Sendable, Equatable {
        public let tool: String
        public let summary: String
    }

    public struct Item: Codable, Sendable, Equatable, Identifiable {
        public let optionId: String
        public let label: String
        public let reason: String?
        public let action: Action?
        public let ownerPresence: Bool
        public let launch: String?
        public let chatDeletion: OfferedDeletion?
        public let state: State
        public var id: String { optionId }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            optionId = try container.decode(String.self, forKey: .optionId)
            label = try container.decode(String.self, forKey: .label)
            reason = try container.decodeIfPresent(String.self, forKey: .reason)
            action = try container.decodeIfPresent(Action.self, forKey: .action)
            ownerPresence = try container.decodeIfPresent(Bool.self, forKey: .ownerPresence) ?? (action != nil)
            launch = try container.decodeIfPresent(String.self, forKey: .launch)
            chatDeletion = try? container.decodeIfPresent(OfferedDeletion.self, forKey: .chatDeletion)
            state = try container.decode(State.self, forKey: .state)
        }
        public var isOpen: Bool { state == .open }
    }

    public let setId: String
    public let items: [Item]

    public func choiceKey(threadId: String, messageId: String, item: Item) -> String {
        let digest = Hashing.sha256(Data([threadId, messageId, setId, item.optionId].joined(separator: "\n").utf8))
        return "device-option-" + digest.map { String(format: "%02x", $0) }.joined()
    }
}

public struct ThreadRunSummary: Codable, Sendable, Equatable {
    public let runId: String
    public let revision: Int
    public let status: String
    public let progress: RoundProgress?

    public static let workingStates: Set<String> = ["accepted", "building_context", "running"]
    public static let endedStates: Set<String> = ["completed", "failed", "cancelled"]

    public init(runId: String, revision: Int, status: String, progress: RoundProgress? = nil) {
        self.runId = runId
        self.revision = revision
        self.status = status
        self.progress = progress
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        runId = try container.decode(String.self, forKey: .runId)
        revision = try container.decode(Int.self, forKey: .revision)
        status = try container.decode(String.self, forKey: .status)
        progress = try? container.decodeIfPresent(RoundProgress.self, forKey: .progress)
    }

    public var isWorking: Bool { Self.workingStates.contains(status) }

    public var awaitsApproval: Bool { status == "awaiting_approval" }

    public var hasEnded: Bool { Self.endedStates.contains(status) }

    public var inBackground: Bool { progress?.inBackground ?? false }

    public var isUnderWay: Bool { progress?.line.isUnderWay ?? false }

    public var handedToItsJob: Bool { progress?.receipt?.kind == .joined && status == "cancelled" }

    public func following(_ held: ThreadRunSummary?) -> ThreadRunSummary {
        guard let held, held.runId == runId else { return self }
        if held.revision > revision { return held }
        guard held.revision == revision, let known = held.progress, let progress, known.isNewer(than: progress) else { return self }
        return held
    }

    func isPlacedLike(_ other: ThreadRunSummary) -> Bool {
        guard runId == other.runId, status == other.status else { return false }
        switch (progress, other.progress) {
        case (nil, nil): return true
        case let (mine?, theirs?):
            return mine.messageId == theirs.messageId && mine.forMessageId == theirs.forMessageId
                && mine.inBackground == theirs.inBackground && mine.line.looksLike(theirs.line)
                && handedToItsJob == other.handedToItsJob && mine.receipt?.jobMessageId == theirs.receipt?.jobMessageId
                && mine.foldedInto == theirs.foldedInto && mine.answer?.below == theirs.answer?.below
        default: return false
        }
    }
}

extension [ThreadRunSummary] {
    public func updated(by newer: [ThreadRunSummary]) -> [ThreadRunSummary] {
        var merged = self
        var places = Dictionary(enumerated().map { ($0.element.runId, $0.offset) }, uniquingKeysWith: { _, last in last })
        for run in newer {
            if let place = places[run.runId] {
                merged[place] = run.following(merged[place])
            } else {
                places[run.runId] = merged.count
                merged.append(run)
            }
        }
        return merged
    }
}

public struct ThreadCollection: Codable, Sendable, Equatable {
    public let threads: [ThreadSummary]
    public let nextCursor: String?
}

public struct ThreadDetail: Codable, Sendable, Equatable {
    public let thread: ThreadSummary
    public let messages: [ThreadMessage]
    public let runs: [ThreadRunSummary]
    public let nextSequence: Int?

    public init(thread: ThreadSummary, messages: [ThreadMessage], runs: [ThreadRunSummary], nextSequence: Int?) {
        self.thread = thread
        self.messages = messages
        self.runs = runs
        self.nextSequence = nextSequence
    }
}

struct GatewayEnvelope<Payload: Decodable>: Decodable {
    let type: String
    let payload: Payload
}

public enum CommandOutcome: Sendable, Equatable {
    case accepted(threadRevision: Int, replayed: Bool)
    case conflict(reasonCode: String, latest: ThreadSummary?)
}

struct CommandResultPayload: Decodable {
    let threadId: String?
    let threadRevision: Int
    let replayed: Bool
}

public struct CreatedThread: Sendable, Equatable {
    public let threadId: String
    public let threadRevision: Int
}

public enum AnswerLocale: String, Codable, Sendable, CaseIterable {
    case chinese = "zh-CN"
    case english = "en"
    case japanese = "ja"

    public static func matching(preferredLanguages: [String]) -> AnswerLocale {
        for language in preferredLanguages {
            let lowered = language.lowercased()
            if lowered.hasPrefix("zh") { return .chinese }
            if lowered.hasPrefix("ja") { return .japanese }
            if lowered.hasPrefix("en") { return .english }
        }
        return .chinese
    }
}

struct ConflictPayload: Decodable {
    let reasonCode: String
    let latest: ThreadSummary?
}

public struct ThreadEvent: Codable, Sendable, Equatable {
    public let eventId: String
    public let threadId: String
    public let revision: Int
    public let cursor: String
    public let eventType: String
    public let payloadRef: String?
    public let occurredAt: String
}

public struct ExecutionText: Codable, Sendable, Equatable {
    public let threadId: String
    public let runId: String
    public let itemId: String
    public let offset: Int
    public let text: String
    public var emittedAt: String? = nil
}
