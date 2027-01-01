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
    public let motion: String?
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
        motion: String? = nil,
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
        self.motion = motion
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
    public let progress: RoundProgress?
    public let afterSequence: Int
    public let traceSequence: Int
    public let records: [ExecutionRecord]

    public init(threadId: String, runId: String, runRevision: Int, runStatus: String, progress: RoundProgress? = nil, afterSequence: Int, traceSequence: Int, records: [ExecutionRecord]) {
        self.threadId = threadId
        self.runId = runId
        self.runRevision = runRevision
        self.runStatus = runStatus
        self.progress = progress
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
    public var motion: String? = nil
    public var output: String? = nil
    public var outputFields: [JSONField] = []
    public var imageSequence: Int? = nil
    public var usesBrowser: Bool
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
        motion: String? = nil,
        output: String? = nil,
        outputFields: [JSONField] = [],
        imageSequence: Int? = nil,
        usesBrowser: Bool = false,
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
        self.motion = motion
        self.output = output
        self.outputFields = outputFields
        self.imageSequence = imageSequence
        self.usesBrowser = usesBrowser
        self.showsPage = showsPage
        self.place = place
        self.titleOnOwnerMac = titleOnOwnerMac
    }

    public var isOnOwnerMac: Bool { place == .ownerMac }

    public var hasPageOnHimawarisComputer: Bool {
        guard usesBrowser else { return false }
        return switch place {
        case .ownerMac: false
        case .ownComputer: true
        case nil: phase == .completed || phase == .failed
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

public extension ProcessStep {
    static let writingRecordName = "runtime.tool_call.writing"
    static let imageRecordName = "runtime.tool_image"

    static func inBrowser(_ records: [ExecutionRecord]) -> [ProcessStep] {
        guard records.contains(where: { $0.name == browserToolName }) else { return [] }
        return all(in: records).filter(\.hasPageOnHimawarisComputer)
    }

    static func all(in records: [ExecutionRecord]) -> [ProcessStep] {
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
                motion: Self.present(record.motion) ?? previous?.motion,
                output: Self.present(record.output) ?? previous?.output,
                input: Self.present(record.input) ?? previous?.input
            )
        }
        return order.compactMap { itemId in
            guard let last = latest[itemId], let start = first[itemId] else { return nil }
            let bytes = written[itemId].flatMap { $0.sequence >= last.sequence ? $0.bytes : nil }
            return ProcessStep(
                id: itemId,
                title: last.activity ?? (last.kind == .unrecognized ? last.name : ""),
                icon: last.kind == .unrecognized ? .point : ProcessIcon.chosen(last.activityIcon),
                phase: last.kind == .unrecognized ? .unrecognized : last.phase,
                startedAt: start.occurredAt,
                endedAt: last.occurredAt,
                writtenBytes: bytes,
                writingFile: bytes == nil || last.name != Self.writeToolName ? nil : Self.fileName(input: last.input),
                input: last.input,
                inputFields: inputFields[itemId] ?? [],
                tool: last.kind == .tool ? last.name : nil,
                motion: last.motion,
                output: last.output,
                outputFields: outputFields[itemId] ?? [],
                imageSequence: images[itemId],
                usesBrowser: last.name == Self.browserToolName,
                showsPage: last.name == Self.browserToolName && Self.showsPage(input: last.input),
                place: places[itemId]?.place,
                titleOnOwnerMac: macTitles[itemId]
            )
        }
    }

    static let writeToolName = "write"
    static let browserToolName = "browser"
    static let appToolName = "app_action"

    var outsideApp: String? {
        struct Asked: Decodable {
            let app: String?
        }
        guard tool == Self.appToolName, let input, let asked = try? JSONDecoder().decode(Asked.self, from: Data(input.utf8)) else { return nil }
        return asked.app.flatMap { $0.isEmpty ? nil : $0 }
    }

    internal static func showsPage(input: String?) -> Bool {
        struct Arguments: Decodable { let show: Bool? }
        guard let data = input?.data(using: .utf8) else { return false }
        return (try? JSONDecoder().decode(Arguments.self, from: data))?.show ?? false
    }

    internal static func fileName(input: String?) -> String? {
        struct Arguments: Decodable { let path: String? }
        guard let data = input?.data(using: .utf8),
              let path = (try? JSONDecoder().decode(Arguments.self, from: data))?.path,
              let name = path.split(separator: "/").last.map(String.init),
              let named = present(name)
        else { return nil }
        return named
    }

    internal static func present(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    var isUnderWay: Bool { phase == .started || phase == .updated || phase == .waiting }
}

public extension [ProcessStep] {
    var stoppedInBrowser: ProcessStep? {
        guard let last, last.usesBrowser, !last.title.isEmpty else { return nil }
        return last
    }
}

public enum ExecutionRefresh {
    public static func needed(loaded: Bool, loadedAfterEnd: Bool, runStatus: String?) -> Bool {
        guard loaded, let runStatus, ThreadRunSummary.endedStates.contains(runStatus) else { return true }
        return !loadedAfterEnd
    }
}

public enum RoundSteps: Sendable, Equatable {
    case loading
    case unreadable
    case underWay(ProcessLine)
    case noTools
    case steps([ProcessStep])

    public static func of(records: [ExecutionRecord]?, failed: Bool, line: ProcessLine?) -> RoundSteps {
        guard let records else { return failed ? .unreadable : .loading }
        let steps = ProcessStep.all(in: records)
        if !steps.isEmpty { return .steps(steps) }
        if let line, line.isUnderWay { return .underWay(line) }
        return .noTools
    }
}
