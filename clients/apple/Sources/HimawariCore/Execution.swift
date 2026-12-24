import Foundation

public enum ExecutionRecordKind: String, Codable, Sendable {
    case message
    case tool
    case status
    case unrecognized
}

public enum ExecutionPhase: String, Codable, Sendable {
    case started
    case updated
    case completed
    case failed
    case waiting
    case stopped
    case unavailable
    case unrecognized
}

public struct ExecutionRecord: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let sequence: Int
    public let itemId: String
    public let kind: ExecutionRecordKind
    public let phase: ExecutionPhase
    public let name: String
    public let text: String
    public let occurredAt: Date
    public let activity: String?
    public let activityIcon: String?
    public let output: String?
    public let input: String?
    public let fields: [JSONField]?

    public init(
        id: String,
        sequence: Int,
        itemId: String,
        kind: ExecutionRecordKind,
        phase: ExecutionPhase,
        name: String,
        text: String = "",
        occurredAt: Date,
        activity: String? = nil,
        activityIcon: String? = nil,
        output: String? = nil,
        input: String? = nil,
        fields: [JSONField]? = nil
    ) {
        self.id = id
        self.sequence = sequence
        self.itemId = itemId
        self.kind = kind
        self.phase = phase
        self.name = name
        self.text = text
        self.occurredAt = occurredAt
        self.activity = activity
        self.activityIcon = activityIcon
        self.output = output
        self.input = input
        self.fields = fields
    }
}

public struct RecalledConversation: Sendable, Equatable, Identifiable, Decodable {
    public struct File: Sendable, Equatable, Decodable {
        public let name: String
        public let kind: String

        public init(name: String, kind: String) {
            self.name = name
            self.kind = kind
        }

        public var isImage: Bool { kind == AttachmentKind.image.rawValue }
        public var isPlace: Bool { kind == "place" }
    }

    public let day: String
    public let conversationId: String
    public let sequence: Int
    public let preview: String
    public let files: [File]

    public var id: String { "\(conversationId):\(sequence)" }

    public init(day: String, conversationId: String, sequence: Int, preview: String, files: [File] = []) {
        self.day = day
        self.conversationId = conversationId
        self.sequence = sequence
        self.preview = preview
        self.files = files
    }

    private enum CodingKeys: String, CodingKey {
        case day, conversationId, sequence, preview, files
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        day = try container.decode(String.self, forKey: .day)
        conversationId = try container.decode(String.self, forKey: .conversationId)
        sequence = try container.decode(Int.self, forKey: .sequence)
        preview = try container.decode(String.self, forKey: .preview)
        files = try container.decodeIfPresent([File].self, forKey: .files) ?? []
    }

    public static let recordName = "conversation.recall"

    public static func used(in records: [ExecutionRecord]) -> [RecalledConversation] {
        let decoder = JSONDecoder()
        var seen = Set<String>()
        return records
            .filter { $0.kind == .status && $0.name == recordName }
            .sorted { $0.sequence < $1.sequence }
            .flatMap { record in
                (record.output ?? "").split(separator: "\n").compactMap { line in
                    try? decoder.decode(RecalledConversation.self, from: Data(line.utf8))
                }
            }
            .filter { seen.insert($0.id).inserted }
    }
}

public struct ExecutionPage: Codable, Sendable, Equatable {
    public let records: [ExecutionRecord]
    public let nextSequence: Int?
}

public struct ExecutionPush: Codable, Sendable, Equatable {
    public let threadId: String
    public let runId: String
    public let runRevision: Int
    public let runStatus: String
    public let afterSequence: Int
    public let traceSequence: Int
    public let records: [ExecutionRecord]

    public init(threadId: String, runId: String, runRevision: Int, runStatus: String, afterSequence: Int, traceSequence: Int, records: [ExecutionRecord]) {
        self.threadId = threadId
        self.runId = runId
        self.runRevision = runRevision
        self.runStatus = runStatus
        self.afterSequence = afterSequence
        self.traceSequence = traceSequence
        self.records = records
    }
}

public enum ExecutionMerge {
    public static func isLive(_ record: ExecutionRecord) -> Bool {
        record.id.hasPrefix("live:")
    }

    public static func stored(_ records: [ExecutionRecord]) -> [ExecutionRecord] {
        records.filter { !isLive($0) }
    }

    public static func appending(_ push: ExecutionPush, to known: [ExecutionRecord]?, shownThrough: Int?) -> [ExecutionRecord]? {
        let kept = stored(known ?? [])
        let through = max(shownThrough ?? 0, kept.map(\.sequence).max() ?? 0)
        guard push.afterSequence <= through else { return nil }
        var seen = Set(kept.map(\.id))
        let added = push.records.filter { isLive($0) || seen.insert($0.id).inserted }
        return (kept + added).sorted { $0.sequence < $1.sequence }
    }
}

public enum ProcessIcon: String, CaseIterable, Sendable {
    case bulb, affiliate, pencilPlus = "pencil-plus", listCheck = "list-check", history, stack2 = "stack-2"
    case calendar, bell, mail, message2 = "message-2", phone, clipboardList = "clipboard-list"
    case train, car, walk, plane, mapPin = "map-pin", cloud
    case worldSearch = "world-search", world, fileText = "file-text", filePencil = "file-pencil", table, photo
    case terminal2 = "terminal-2", calculator, creditCard = "credit-card", download, users, puzzle
    case ear, eye, currentLocation = "current-location", heartbeat, deviceMobile = "device-mobile", homeBolt = "home-bolt"
    case handStop = "hand-stop", alertCircle = "alert-circle", playerStop = "player-stop", check
    case point

    public static let outcomes: Set<ProcessIcon> = [.handStop, .alertCircle, .playerStop, .check]

    public static func chosen(_ name: String?) -> ProcessIcon {
        guard let name, let icon = ProcessIcon(rawValue: name), !outcomes.contains(icon), icon != .puzzle else { return .point }
        return icon
    }
}

public struct ProcessStep: Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let icon: ProcessIcon
    public let phase: ExecutionPhase
    public let startedAt: Date
    public let endedAt: Date
    public var writtenBytes: Int? = nil
    public var writingFile: String? = nil
    public var input: String? = nil
    public var inputFields: [JSONField] = []
    public var tool: String? = nil
    public var output: String? = nil
    public var outputFields: [JSONField] = []
    public var imageSequence: Int? = nil
    public var browser: BrowserProfile? = nil
    public var showsPage: Bool
    public var place: BrowserPlace?
    public var titleOnOwnerMac: String?

    public init(
        id: String,
        title: String,
        icon: ProcessIcon,
        phase: ExecutionPhase,
        startedAt: Date,
        endedAt: Date,
        writtenBytes: Int? = nil,
        writingFile: String? = nil,
        input: String? = nil,
        inputFields: [JSONField] = [],
        tool: String? = nil,
        output: String? = nil,
        outputFields: [JSONField] = [],
        imageSequence: Int? = nil,
        browser: BrowserProfile? = nil,
        showsPage: Bool = false,
        place: BrowserPlace? = nil,
        titleOnOwnerMac: String? = nil
    ) {
        self.id = id
        self.title = title
        self.icon = icon
        self.phase = phase
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.writtenBytes = writtenBytes
        self.writingFile = writingFile
        self.input = input
        self.inputFields = inputFields
        self.tool = tool
        self.output = output
        self.outputFields = outputFields
        self.imageSequence = imageSequence
        self.browser = browser
        self.showsPage = showsPage
        self.place = place
        self.titleOnOwnerMac = titleOnOwnerMac
    }

    public var isOnOwnerMac: Bool { place == .ownerMac }

    public var hasPageOnHimawarisComputer: Bool {
        switch (browser, place) {
        case (nil, _), (_, .ownerMac): false
        case (.owner, nil): phase == .completed || phase == .failed
        case (.some, _): true
        }
    }
}

public enum BrowserPlace: String, Sendable, Equatable {
    case ownerMac = "mac_chrome"
    case ownComputer = "own_computer"

    static let recordPrefix = "runtime.tool_place."
    static let titleRecordName = "runtime.tool_title.mac_chrome"

    public var recordName: String { Self.recordPrefix + rawValue }
}

public struct RunFailure: Sendable, Equatable {
    public struct Refusal: Sendable, Equatable, Decodable {
        public let provider: String
        public let reason: ModelRefusal
        public let httpStatus: Int
        public let detail: String
        public let defaultAlsoRefused: Bool

        public init(provider: String, reason: ModelRefusal, httpStatus: Int, detail: String, defaultAlsoRefused: Bool) {
            self.provider = provider
            self.reason = reason
            self.httpStatus = httpStatus
            self.detail = detail
            self.defaultAlsoRefused = defaultAlsoRefused
        }

        public var link: URL? { ModelRefusal.link(in: detail) }
    }

    public let code: String
    public let retried: Bool
    public let refusal: Refusal?

    public init(code: String, retried: Bool, refusal: Refusal? = nil) {
        self.code = code
        self.retried = retried
        self.refusal = refusal
    }

    public static let recordName = "runtime.failed"

    public static func last(in records: [ExecutionRecord]) -> RunFailure? {
        let failures = records
            .filter { $0.kind == .status && $0.name == recordName && $0.phase == .failed }
            .sorted { $0.sequence < $1.sequence }
        guard let last = failures.last else { return nil }
        let refusal = last.output
            .flatMap { $0.data(using: .utf8) }
            .flatMap { try? JSONDecoder().decode(Refusal.self, from: $0) }
        return RunFailure(code: last.text, retried: failures.count > 1, refusal: refusal)
    }
}

public struct ModelSubstitution: Sendable, Equatable, Decodable {
    public let chosenModelRef: String
    public let chosenModelName: String
    public let modelRef: String
    public let modelName: String
    public let provider: String
    public let reason: ModelRefusal
    public let httpStatus: Int

    public init(chosenModelRef: String, chosenModelName: String, modelRef: String, modelName: String, provider: String, reason: ModelRefusal, httpStatus: Int) {
        self.chosenModelRef = chosenModelRef
        self.chosenModelName = chosenModelName
        self.modelRef = modelRef
        self.modelName = modelName
        self.provider = provider
        self.reason = reason
        self.httpStatus = httpStatus
    }

    public static let recordName = "runtime.model_substituted"

    public static func last(in records: [ExecutionRecord]) -> ModelSubstitution? {
        records
            .filter { $0.kind == .status && $0.name == recordName }
            .sorted { $0.sequence < $1.sequence }
            .last
            .flatMap { $0.text.data(using: .utf8) }
            .flatMap { try? JSONDecoder().decode(ModelSubstitution.self, from: $0) }
    }
}

public enum ProcessLine: Sendable, Equatable {
    case preparing
    case thinking
    case answering
    case working(current: ProcessStep, setback: ProcessStep?)
    case waiting(ProcessStep)
    case finished(steps: [ProcessStep], seconds: Int)
    case failed(steps: [ProcessStep], seconds: Int, failure: RunFailure?)
    case stopped(steps: [ProcessStep], seconds: Int)
    case unconfirmed(steps: [ProcessStep])

    public static let unconfirmedRunStatus = "reconciling_external_result"
    public static let terminalRunStatuses: Set<String> = ["completed", "failed", "cancelled"]
    public static let writingRecordName = "runtime.tool_call.writing"
    public static let imageRecordName = "runtime.tool_image"
    static let modelPreparingRecordNames: Set<String> = ["runtime.turn_started", "runtime.thinking.ended", "runtime.tool_call.started"]
    static let thinkingRecordName = "runtime.thinking.started"
    static let answeringRecordName = "runtime.text.started"

    static func modelActivity(of record: ExecutionRecord) -> ProcessLine? {
        guard record.kind == .status else { return nil }
        if record.phase == .started { return .preparing }
        if record.name == thinkingRecordName { return .thinking }
        if record.name == answeringRecordName { return .answering }
        return modelPreparingRecordNames.contains(record.name) ? .preparing : nil
    }

    static func latestModelActivity(in sorted: [ExecutionRecord], after stepSequence: Int?) -> ProcessLine? {
        guard let latest = sorted.last(where: { modelActivity(of: $0) != nil }),
              stepSequence.map({ latest.sequence > $0 }) ?? true
        else { return nil }
        return modelActivity(of: latest)
    }

    public static func browserSteps(in records: [ExecutionRecord]) -> [ProcessStep] {
        guard records.contains(where: { $0.name == browserToolName }) else { return [] }
        return steps(from: records).filter(\.hasPageOnHimawarisComputer)
    }

    public static func startedAt(records: [ExecutionRecord]) -> Date? {
        records.map(\.occurredAt).min()
    }

    public static func steps(from records: [ExecutionRecord]) -> [ProcessStep] {
        var order: [String] = []
        var latest: [String: ExecutionRecord] = [:]
        var first: [String: ExecutionRecord] = [:]
        var written: [String: (sequence: Int, bytes: Int)] = [:]
        for record in records where record.kind == .status && record.name == writingRecordName {
            guard let bytes = Int(record.text), bytes >= 0 else { continue }
            if let seen = written[record.itemId], seen.sequence > record.sequence { continue }
            written[record.itemId] = (record.sequence, bytes)
        }
        var inputFields: [String: [JSONField]] = [:]
        var outputFields: [String: [JSONField]] = [:]
        var images: [String: Int] = [:]
        for record in records where record.kind == .status && record.name == imageRecordName {
            images[record.itemId] = max(images[record.itemId] ?? 0, record.sequence)
        }
        var places: [String: (sequence: Int, place: BrowserPlace)] = [:]
        var macTitles: [String: String] = [:]
        for record in records where record.kind == .status {
            if record.name == BrowserPlace.titleRecordName { macTitles[record.itemId] = Self.present(record.text) }
            guard record.name.hasPrefix(BrowserPlace.recordPrefix),
                  let place = BrowserPlace(rawValue: String(record.name.dropFirst(BrowserPlace.recordPrefix.count))),
                  (places[record.itemId]?.sequence ?? 0) <= record.sequence
            else { continue }
            places[record.itemId] = (record.sequence, place)
        }
        for record in records.sorted(by: { $0.sequence < $1.sequence }) where record.kind == .tool || record.kind == .unrecognized {
            if latest[record.itemId] == nil {
                order.append(record.itemId)
                first[record.itemId] = record
            }
            if let fields = record.fields {
                if Self.present(record.input) != nil { inputFields[record.itemId] = fields }
                if Self.present(record.output) != nil { outputFields[record.itemId] = fields }
            }
            let previous = latest[record.itemId]
            latest[record.itemId] = ExecutionRecord(
                id: record.id,
                sequence: record.sequence,
                itemId: record.itemId,
                kind: record.kind,
                phase: record.phase,
                name: record.name,
                text: record.text,
                occurredAt: record.occurredAt,
                activity: Self.present(record.activity) ?? previous?.activity,
                activityIcon: Self.present(record.activityIcon) ?? previous?.activityIcon,
                output: Self.present(record.output) ?? previous?.output,
                input: Self.present(record.input) ?? previous?.input
            )
        }
        return order.compactMap { itemId in
            guard let last = latest[itemId], let start = first[itemId] else { return nil }
            let bytes = written[itemId].flatMap { $0.sequence >= last.sequence ? $0.bytes : nil }
            return ProcessStep(
                id: itemId,
                title: last.activity ?? last.name,
                icon: last.kind == .unrecognized ? .point : ProcessIcon.chosen(last.activityIcon),
                phase: last.kind == .unrecognized ? .unrecognized : last.phase,
                startedAt: start.occurredAt,
                endedAt: last.occurredAt,
                writtenBytes: bytes,
                writingFile: bytes == nil || last.name != Self.writeToolName ? nil : Self.fileName(input: last.input),
                input: last.input,
                inputFields: inputFields[itemId] ?? [],
                tool: last.kind == .tool ? last.name : nil,
                output: last.output,
                outputFields: outputFields[itemId] ?? [],
                imageSequence: images[itemId],
                browser: last.name == Self.browserToolName ? Self.browserProfile(input: last.input) : nil,
                showsPage: last.name == Self.browserToolName && Self.showsPage(input: last.input),
                place: places[itemId]?.place,
                titleOnOwnerMac: macTitles[itemId]
            )
        }
    }

    public static let writeToolName = "write"
    public static let browserToolName = "browser"

    static func browserProfile(input: String?) -> BrowserProfile {
        struct Arguments: Decodable { let browser: String? }
        guard let data = input?.data(using: .utf8),
              let named = (try? JSONDecoder().decode(Arguments.self, from: data))?.browser,
              let profile = BrowserProfile(rawValue: named)
        else { return .public }
        return profile
    }

    static func showsPage(input: String?) -> Bool {
        struct Arguments: Decodable { let show: Bool? }
        guard let data = input?.data(using: .utf8) else { return false }
        return (try? JSONDecoder().decode(Arguments.self, from: data))?.show ?? false
    }

    static func fileName(input: String?) -> String? {
        struct Arguments: Decodable { let path: String? }
        guard let data = input?.data(using: .utf8),
              let path = (try? JSONDecoder().decode(Arguments.self, from: data))?.path,
              let name = path.split(separator: "/").last.map(String.init),
              let named = present(name)
        else { return nil }
        return named
    }

    static func present(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    public static func make(records: [ExecutionRecord], runStatus: String) -> ProcessLine {
        let steps = steps(from: records)
        let sorted = records.sorted { $0.sequence < $1.sequence }
        let seconds: Int = {
            guard let start = sorted.first?.occurredAt, let end = sorted.last?.occurredAt else { return 0 }
            return max(0, Int(end.timeIntervalSince(start).rounded()))
        }()
        if terminalRunStatuses.contains(runStatus) {
            switch runStatus {
            case "cancelled": return .stopped(steps: steps, seconds: seconds)
            case "failed": return .failed(steps: steps, seconds: seconds, failure: RunFailure.last(in: records))
            default: return .finished(steps: steps, seconds: seconds)
            }
        }
        if runStatus == unconfirmedRunStatus { return .unconfirmed(steps: steps) }
        if let latest = sorted.last, latest.phase == .waiting, latest.kind == .tool || latest.kind == .status {
            let step = (latest.kind == .tool ? steps.first(where: { $0.id == latest.itemId }) : steps.last)
                ?? ProcessStep(id: latest.itemId, title: Self.present(latest.activity) ?? "", icon: ProcessIcon.chosen(latest.activityIcon), phase: .waiting, startedAt: latest.occurredAt, endedAt: latest.occurredAt)
            return .waiting(ProcessStep(id: step.id, title: step.title, icon: step.icon, phase: .waiting, startedAt: step.startedAt, endedAt: latest.occurredAt, browser: step.browser, showsPage: step.showsPage, place: step.place, titleOnOwnerMac: step.titleOnOwnerMac))
        }
        if runStatus == "awaiting_approval" {
            let at = sorted.last?.occurredAt ?? Date()
            return .waiting(ProcessStep(id: "approval", title: "", icon: ProcessIcon.chosen(nil), phase: .waiting, startedAt: at, endedAt: at))
        }
        let latestUnknownStatus = sorted.last(where: { $0.kind == .status && $0.phase == .unrecognized })
        if let unknown = latestUnknownStatus, unknown == sorted.last || steps.isEmpty {
            return .working(current: ProcessStep(id: unknown.itemId, title: Self.present(unknown.activity) ?? unknown.name, icon: .point, phase: .unrecognized, startedAt: unknown.occurredAt, endedAt: unknown.occurredAt), setback: nil)
        }
        let stepSequence = sorted.last(where: { $0.kind == .tool || $0.kind == .unrecognized })?.sequence
        guard let current = steps.last else { return latestModelActivity(in: sorted, after: nil) ?? .preparing }
        if current.phase != .failed, current.phase != .unavailable, let activity = latestModelActivity(in: sorted, after: stepSequence) {
            return activity
        }
        let setback = steps.dropLast().last.flatMap { $0.phase == .failed || $0.phase == .unavailable ? $0 : nil }
        if current.phase == .failed || current.phase == .unavailable {
            return .working(current: current, setback: nil)
        }
        return .working(current: current, setback: setback)
    }
}

public extension ProcessLine {
    var hasNothingToShow: Bool {
        if case let .finished(steps, _) = self { return steps.isEmpty }
        return false
    }

    public var isInProgress: Bool {
        switch self {
        case .preparing, .thinking, .answering, .working: true
        case .waiting, .finished, .failed, .stopped, .unconfirmed: false
        }
    }

    public var offersRetry: Bool {
        switch self {
        case .failed, .unconfirmed: true
        case .preparing, .thinking, .answering, .working, .waiting, .finished, .stopped: false
        }
    }

    public var showsInTranscript: Bool {
        if case .finished = self { return false }
        return true
    }

    public var stoppedInBrowser: ProcessStep? {
        guard case let .stopped(steps, _) = self, let last = steps.last, last.browser != nil, !last.title.isEmpty else { return nil }
        return last
    }

    public var finishedSteps: [ProcessStep]? {
        if case let .finished(steps, _) = self, !steps.isEmpty { return steps }
        return nil
    }
}

public enum ExecutionRefresh {
    public static func needed(loaded: Bool, loadedAfterEnd: Bool, runStatus: String?) -> Bool {
        guard loaded, let runStatus, ProcessLine.terminalRunStatuses.contains(runStatus) else { return true }
        return !loadedAfterEnd
    }
}

public enum TranscriptLayout {
    public enum Entry: Equatable, Sendable {
        case message(ThreadMessage)
        case process(runId: String)
    }

    public static let unansweredEndings: Set<String> = ["failed", "cancelled"]

    public static func entries(messages: [ThreadMessage], runs: [ThreadRunSummary]) -> [Entry] {
        let status = Dictionary(runs.map { ($0.runId, $0.status) }, uniquingKeysWith: { _, last in last })
        let answered = Set(messages.compactMap { $0.role == .agent ? $0.runId : nil })
        var shown = Set<String>()
        var entries: [Entry] = []
        for message in messages {
            if message.role == .agent, let runId = message.runId, status[runId] != nil, shown.insert(runId).inserted {
                entries.append(.process(runId: runId))
            }
            entries.append(.message(message))
            if message.role == .owner, let runId = message.runId, let ended = status[runId], !answered.contains(runId),
               unansweredEndings.contains(ended) || ended == ProcessLine.unconfirmedRunStatus, shown.insert(runId).inserted {
                entries.append(.process(runId: runId))
            }
        }
        for run in runs where !shown.contains(run.runId) && !ProcessLine.terminalRunStatuses.contains(run.status) {
            shown.insert(run.runId)
            entries.append(.process(runId: run.runId))
        }
        return entries
    }

    public static func resendableQuestion(of runId: String, in messages: [ThreadMessage]) -> ThreadMessage? {
        guard let question = messages.last(where: { $0.role == .owner }), question.runId == runId, question.files.isEmpty else { return nil }
        return question
    }

    public static func line(records: [ExecutionRecord]?, runStatus: String) -> ProcessLine? {
        if ProcessLine.terminalRunStatuses.contains(runStatus), records == nil, !unansweredEndings.contains(runStatus) { return nil }
        let line = ProcessLine.make(records: records ?? [], runStatus: runStatus)
        return line.hasNothingToShow ? nil : line
    }
}

public enum RoundSteps: Sendable, Equatable {
    case loading
    case unreadable
    case noTools
    case steps([ProcessStep])

    public static func of(records: [ExecutionRecord]?, failed: Bool) -> RoundSteps {
        guard let records else { return failed ? .unreadable : .loading }
        let steps = ProcessLine.steps(from: records)
        return steps.isEmpty ? .noTools : .steps(steps)
    }
}
