import Foundation

public struct BackgroundWork: Decodable, Sendable, Equatable {
    public let matters: [Matter]
    public let rounds: [Round]

    public init(matters: [Matter], rounds: [Round] = []) {
        self.matters = matters
        self.rounds = rounds
    }

    private enum CodingKeys: String, CodingKey {
        case matters
    }

    public init(from decoder: any Decoder) throws {
        self.init(matters: try decoder.container(keyedBy: CodingKeys.self).decode([Matter].self, forKey: .matters))
    }

    public struct Round: Decodable, Sendable, Equatable {
        public let runId: String
        public let threadId: String
        public let revision: Int
        public let status: String
        public let title: String?
        public let progress: RoundProgress

        public init(runId: String, threadId: String, revision: Int, status: String, title: String?, progress: RoundProgress) {
            self.runId = runId
            self.threadId = threadId
            self.revision = revision
            self.status = status
            self.title = title
            self.progress = progress
        }

        var run: ThreadRunSummary {
            ThreadRunSummary(runId: runId, revision: revision, status: status, progress: progress)
        }

        func following(_ push: ExecutionPush) -> Round {
            guard push.runId == runId, push.runRevision >= revision else { return self }
            return Round(runId: runId, threadId: threadId, revision: push.runRevision, status: push.runStatus, title: title, progress: push.progress ?? progress)
        }
    }

    public struct Matter: Decodable, Sendable, Equatable, Identifiable {
        public let matter: String
        public let subthreads: [Subthread]
        public var id: String { matter }

        public init(matter: String, subthreads: [Subthread]) {
            self.matter = matter
            self.subthreads = subthreads
        }

        public var isOpen: Bool { subthreads.contains { $0.status == .open } }
        public var spentMicros: Int { subthreads.filter(\.isTaskRoot).reduce(0) { $0 + $1.spentMicros } }
        public var updatedAt: Date { subthreads.map(\.updatedAt).max() ?? .distantPast }
        public var forMessageId: String? { subthreads.lazy.compactMap(\.forMessageId).first }
        public var runIds: Set<String> { Set(subthreads.flatMap(\.runs).map(\.runId)) }

        public var result: String? {
            let latest = subthreads.filter(\.isTaskRoot).max { $0.updatedAt < $1.updatedAt }
            let handedBack = latest?.exchangesInOrder.last { $0.direction == .toMain && $0.kind == .result }?.text
            return Subthread.present(handedBack) ?? Subthread.present(latest?.progress)
        }

        var openedByRunIds: [String] { subthreads.compactMap(\.openedByRunId) }

        public func depth(of subthread: Subthread) -> Int {
            var depth = 0
            var parent = subthread.parentSubthreadId
            var seen: Set<String> = [subthread.subthreadId]
            while let id = parent, !seen.contains(id), let above = subthreads.first(where: { $0.subthreadId == id }) {
                seen.insert(id)
                depth += 1
                parent = above.parentSubthreadId
            }
            return depth
        }
    }

    public struct Subthread: Decodable, Sendable, Equatable, Identifiable {
        public enum Status: String, Decodable, Sendable { case open, returned, stopped }
        public enum Activity: String, Decodable, Sendable {
            case queued, running, idle, finished
            case waitingAnswer = "waiting_answer"
            case waitingResult = "waiting_result"
            case overBudget = "over_budget"
        }

        public enum Starter: String, Decodable, Sendable { case owner, himawari = "self" }

        public struct OwnIdea: Decodable, Sendable, Equatable {
            public let basis: String?
            public let told: Bool?
            public let reason: String?

            public init(basis: String?, told: Bool? = nil, reason: String? = nil) {
                self.basis = basis
                self.told = told
                self.reason = reason
            }
        }

        public let subthreadId: String
        public let status: Status
        public let activity: Activity
        public let openedAt: Date
        public let updatedAt: Date
        public let progress: String?
        public let progressAt: Date?
        public let runCount: Int
        public let spentMicros: Int
        public let budgetMicros: Int
        public let title: String?
        public let runs: [Run]
        public let exchanges: [Exchange]
        public let tasks: [TaskItem]
        public let parentSubthreadId: String?
        public let layer: Int?
        public let waitingApproval: Bool?
        public let doing: Doing?
        public let openedByRunId: String?
        public let openedByStepId: String?
        public let forMessageId: String?
        public let onlineComputer: Bool?
        public let startedBy: Starter?
        public let own: OwnIdea?
        public var id: String { subthreadId }

        public struct Doing: Decodable, Sendable, Equatable {
            public let text: String?
            public let icon: String

            public init(text: String?, icon: String) {
                self.text = text
                self.icon = icon
            }
        }

        public init(
            subthreadId: String,
            status: Status,
            activity: Activity,
            openedAt: Date,
            updatedAt: Date,
            progress: String? = nil,
            progressAt: Date? = nil,
            runCount: Int = 0,
            spentMicros: Int = 0,
            budgetMicros: Int,
            title: String? = nil,
            runs: [Run] = [],
            exchanges: [Exchange] = [],
            tasks: [TaskItem] = [],
            parentSubthreadId: String? = nil,
            layer: Int? = nil,
            waitingApproval: Bool? = nil,
            doing: Doing? = nil,
            openedByRunId: String? = nil,
            openedByStepId: String? = nil,
            forMessageId: String? = nil,
            onlineComputer: Bool? = nil,
            startedBy: Starter? = nil,
            own: OwnIdea? = nil
        ) {
            self.subthreadId = subthreadId
            self.status = status
            self.activity = activity
            self.openedAt = openedAt
            self.updatedAt = updatedAt
            self.progress = progress
            self.progressAt = progressAt
            self.runCount = runCount
            self.spentMicros = spentMicros
            self.budgetMicros = budgetMicros
            self.title = title
            self.runs = runs
            self.exchanges = exchanges
            self.tasks = tasks
            self.parentSubthreadId = parentSubthreadId
            self.layer = layer
            self.waitingApproval = waitingApproval
            self.doing = doing
            self.openedByRunId = openedByRunId
            self.openedByStepId = openedByStepId
            self.forMessageId = forMessageId
            self.onlineComputer = onlineComputer
            self.startedBy = startedBy
            self.own = own
        }

        public func stopped() -> Subthread {
            Subthread(
                subthreadId: subthreadId, status: .stopped, activity: .finished,
                openedAt: openedAt, updatedAt: updatedAt, progress: progress, progressAt: progressAt,
                runCount: runCount, spentMicros: spentMicros, budgetMicros: budgetMicros, title: title,
                runs: runs, exchanges: exchanges, tasks: tasks, parentSubthreadId: parentSubthreadId,
                layer: layer, waitingApproval: false, openedByRunId: openedByRunId,
                openedByStepId: openedByStepId, forMessageId: forMessageId, onlineComputer: onlineComputer,
                startedBy: startedBy, own: own
            )
        }
    }

    public struct Run: Decodable, Sendable, Equatable, Identifiable {
        public let runId: String
        public let status: String
        public let startedAt: Date
        public let updatedAt: Date
        public var id: String { runId }

        public init(runId: String, status: String, startedAt: Date, updatedAt: Date) {
            self.runId = runId
            self.status = status
            self.startedAt = startedAt
            self.updatedAt = updatedAt
        }
    }

    public struct Exchange: Decodable, Sendable, Equatable {
        public enum Direction: String, Decodable, Sendable {
            case toSubthread = "to_subthread"
            case toMain = "to_main"
        }

        public enum Kind: String, Decodable, Sendable {
            case brief, message, progress, question, stuck, result, budget
            case resultBoard = "result_board"
        }

        public let direction: Direction
        public let kind: Kind
        public let text: String
        public let at: Date

        public init(direction: Direction, kind: Kind, text: String, at: Date) {
            self.direction = direction
            self.kind = kind
            self.text = text
            self.at = at
        }
    }

    public struct TaskItem: Decodable, Sendable, Equatable, Identifiable {
        public enum Status: String, Decodable, Sendable {
            case pending
            case inProgress = "in_progress"
            case completed
        }

        public let number: Int
        public let status: Status
        public let subject: String?
        public let activeForm: String?
        public var id: Int { number }

        public init(number: Int, status: Status, subject: String? = nil, activeForm: String? = nil) {
            self.number = number
            self.status = status
            self.subject = subject
            self.activeForm = activeForm
        }
    }
}

public struct OnlineComputer: Decodable, Sendable, Equatable {
    public let putAway: Bool
    public let onlyTheseSites: [String]
    public let files: [File]
    public let traffic: Traffic?
    public let back: [Back]
    public let left: [Left]

    public init(putAway: Bool, onlyTheseSites: [String] = [], files: [File] = [], traffic: Traffic?, back: [Back] = [], left: [Left] = []) {
        self.putAway = putAway
        self.onlyTheseSites = onlyTheseSites
        self.files = files
        self.traffic = traffic
        self.back = back
        self.left = left
    }

    public struct File: Decodable, Sendable, Equatable {
        public enum Because: String, Decodable, Sendable {
            case agreed, attached
            case fromOnline = "from_online"
        }

        public let name: String
        public let sizeBytes: Int
        public let because: Because

        public init(name: String, sizeBytes: Int, because: Because) {
            self.name = name
            self.sizeBytes = sizeBytes
            self.because = because
        }
    }

    public struct Traffic: Decodable, Sendable, Equatable {
        public let sites: [Site]
        public let blocked: [Blocked]
        public let more: Bool

        public init(sites: [Site], blocked: [Blocked] = [], more: Bool = false) {
            self.sites = sites
            self.blocked = blocked
            self.more = more
        }
    }

    public struct Site: Decodable, Sendable, Equatable {
        public let host: String
        public let submitted: Bool
        public let agreed: Bool

        public init(host: String, submitted: Bool = false, agreed: Bool = false) {
            self.host = host
            self.submitted = submitted
            self.agreed = agreed
        }
    }

    public struct Blocked: Decodable, Sendable, Equatable {
        public enum Reason: String, Decodable, Sendable {
            case leavesSomethingBehind = "LEAVES_SOMETHING_BEHIND"
            case notJudged = "NOT_JUDGED"
            case bodyNotShown = "BODY_NOT_SHOWN"
            case siteNotAllowed = "SITE_NOT_ALLOWED"
        }

        public let host: String
        public let method: String?
        public let path: String?
        public let reason: Reason

        public init(host: String, method: String? = nil, path: String? = nil, reason: Reason) {
            self.host = host
            self.method = method
            self.path = path
            self.reason = reason
        }
    }

    public struct Back: Decodable, Sendable, Equatable {
        public let path: String
        public let sizeBytes: Int

        public init(path: String, sizeBytes: Int) {
            self.path = path
            self.sizeBytes = sizeBytes
        }
    }

    public struct Left: Decodable, Sendable, Equatable {
        public let name: String
        public let reason: String

        public init(name: String, reason: String) {
            self.name = name
            self.reason = reason
        }
    }
}

public struct TaskTree: Decodable, Sendable, Equatable {
    public let work: BackgroundWork
    public let runs: [RoundRun]

    public init(work: BackgroundWork, runs: [RoundRun]) {
        self.work = work
        self.runs = runs
    }

    public struct RoundRun: Decodable, Sendable, Equatable, Identifiable {
        public enum Kind: String, Decodable, Sendable {
            case owner
            case followUp = "follow_up"
        }

        public let runId: String
        public let startedAt: Date
        public let kind: Kind
        public let causedBy: [String]
        public var id: String { runId }

        public init(runId: String, startedAt: Date, kind: Kind, causedBy: [String]) {
            self.runId = runId
            self.startedAt = startedAt
            self.kind = kind
            self.causedBy = causedBy
        }
    }
}

public struct RoundSummary: Decodable, Sendable, Equatable, Identifiable {
    public let runId: String
    public let title: String?
    public let subthreadCount: Int
    public var id: String { runId }

    public init(runId: String, title: String?, subthreadCount: Int) {
        self.runId = runId
        self.title = title
        self.subthreadCount = subthreadCount
    }
}

public extension BackgroundWork {
    var allSubthreads: [Subthread] { matters.flatMap(\.subthreads) }

    func subthread(_ id: String) -> Subthread? {
        allSubthreads.first { $0.subthreadId == id }
    }

    func opened(by runId: String, step stepId: String, under parent: String?) -> [Subthread] {
        allSubthreads.filter { $0.parentSubthreadId == parent && $0.openedByRunId == runId && $0.openedByStepId == stepId }
    }

    func unplaced(in runId: String, under parent: String?, steps: Set<String>) -> [Subthread] {
        allSubthreads.filter {
            $0.parentSubthreadId == parent && $0.openedByRunId == runId && !($0.openedByStepId.map { steps.contains($0) } ?? false)
        }
    }

    func path(to id: String) -> [Subthread] {
        var chain: [Subthread] = []
        var next: String? = id
        var seen: Set<String> = []
        while let current = next, seen.insert(current).inserted, let node = subthread(current) {
            chain.insert(node, at: 0)
            next = node.parentSubthreadId
        }
        return chain
    }
}

public enum StepTreeRow: Sendable, Equatable, Identifiable {
    case step(ProcessStep, runId: String)
    case subthread(BackgroundWork.Subthread, last: Bool)

    public var id: String {
        switch self {
        case let .step(step, runId): "step:\(runId):\(step.id)"
        case let .subthread(subthread, _): "subthread:\(subthread.subthreadId)"
        }
    }

    public static func rows(runId: String, steps: [ProcessStep], work: BackgroundWork?, under parent: String?) -> [StepTreeRow] {
        var rows: [StepTreeRow] = []
        for step in steps {
            rows.append(.step(step, runId: runId))
            rows += branch(work?.opened(by: runId, step: step.id, under: parent) ?? [])
        }
        rows += branch(work?.unplaced(in: runId, under: parent, steps: Set(steps.map(\.id))) ?? [])
        return rows
    }

    private static func branch(_ subthreads: [BackgroundWork.Subthread]) -> [StepTreeRow] {
        subthreads.sorted { $0.openedAt < $1.openedAt }.enumerated().map { index, subthread in
            .subthread(subthread, last: index == subthreads.count - 1)
        }
    }
}

public enum BackgroundWorkTag: Equatable, Sendable {
    case waitingApproval
    case working
    case waitingAnswer
    case waitingResult
    case overBudget
    case done
    case stopped
}

public enum OwnWorkOutcome: Equatable, Sendable {
    case told
    case keptQuiet(reason: String?)
}

public extension BackgroundWork {
    func following(_ push: ExecutionPush) -> BackgroundWork {
        BackgroundWork(matters: matters, rounds: rounds.map { $0.following(push) })
    }

    func finishedToday(now: Date, calendar: Calendar) -> [Matter] {
        matters
            .filter { !$0.isOpen && calendar.isDate($0.updatedAt, inSameDayAs: now) }
            .sorted { $0.updatedAt > $1.updatedAt }
    }
}

public extension BackgroundWork.Subthread {
    var tag: BackgroundWorkTag? {
        switch status {
        case .returned: return .done
        case .stopped: return .stopped
        case .open: break
        }
        if waitingApproval == true { return .waitingApproval }
        switch activity {
        case .running, .queued: return .working
        case .waitingAnswer: return .waitingAnswer
        case .waitingResult: return .waitingResult
        case .overBudget: return .overBudget
        case .finished: return .done
        case .idle: return nil
        }
    }

    var step: (current: Int, total: Int)? {
        guard !tasks.isEmpty else { return nil }
        let completed = tasks.filter { $0.status == .completed }.count
        return (min(completed + 1, tasks.count), tasks.count)
    }

    var currentDoing: String? {
        guard status != .stopped else { return nil }
        if let said = Self.present(doing?.text) { return said }
        if let active = tasks.first(where: { $0.status == .inProgress }),
           let text = Self.present(active.activeForm) ?? Self.present(active.subject) {
            return text
        }
        return Self.present(progress)
    }

    var doingIcon: ProcessIcon? { doing.map { ProcessIcon.chosen($0.icon) } }

    var isTaskRoot: Bool { parentSubthreadId == nil }

    var outcome: OwnWorkOutcome? {
        guard status == .returned, let told = own?.told else { return nil }
        return told ? .told : .keptQuiet(reason: Self.present(own?.reason))
    }

    var nearBudget: Bool { spentMicros * 10 > budgetMicros * 8 }

    var runsNewestFirst: [BackgroundWork.Run] {
        runs.sorted { $0.startedAt > $1.startedAt }
    }

    var exchangesInOrder: [BackgroundWork.Exchange] {
        exchanges.sorted { $0.at < $1.at }
    }

    internal static func present(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }
}

public enum MicroDollars {
    public static func dollars(_ micros: Int) -> String? {
        guard micros >= 10_000 else { return nil }
        let cents = (micros + 5_000) / 10_000
        return String(format: "%d.%02d", cents / 100, cents % 100)
    }
}

public extension DeviceAPI {
    static let threadGateway = "thread-v3"

    func backgroundWork() async throws -> BackgroundWork {
        struct Snapshot: Decodable {
            let work: BackgroundWork
            let rounds: [BackgroundWork.Round]?
        }
        let snapshot: Snapshot = try await threadSnapshot(type: "thread.background_work", payload: EmptyPayload())
        return BackgroundWork(matters: snapshot.work.matters, rounds: snapshot.rounds ?? [])
    }

    func taskTree(runId: String) async throws -> TaskTree {
        struct Payload: Encodable { let runId: String }
        return try await threadSnapshot(type: "thread.task_tree", payload: Payload(runId: runId))
    }

    func onlineComputer(subthreadId: String) async throws -> OnlineComputer {
        struct Payload: Encodable { let subthreadId: String }
        struct Snapshot: Decodable { let computer: OnlineComputer }
        let snapshot: Snapshot = try await threadSnapshot(type: "thread.online_computer", payload: Payload(subthreadId: subthreadId))
        return snapshot.computer
    }

    func rounds(runIds: [String]) async throws -> [RoundSummary] {
        struct Payload: Encodable { let runIds: [String] }
        struct Snapshot: Decodable { let rounds: [RoundSummary] }
        let snapshot: Snapshot = try await threadSnapshot(type: "thread.rounds", payload: Payload(runIds: runIds))
        return snapshot.rounds
    }

    internal func threadSnapshot<Payload: Encodable, Snapshot: Decodable>(type: String, payload: Payload) async throws -> Snapshot {
        let body = ThreadGatewayRequest(gateway: Self.threadGateway, type: type, messageId: "device-" + RandomToken.base64URL(byteCount: 18), payload: payload)
        let data = try await http.send(DeviceRequest(method: "POST", path: "gateway", body: try JSONEncoder().encode(body)))
        do {
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .custom(Self.timestamp)
            return try decoder.decode(GatewayEnvelope<Snapshot>.self, from: data).payload
        } catch {
            throw DeviceAPIError.invalidResponse
        }
    }
}

private struct EmptyPayload: Encodable {}

private struct ThreadGatewayRequest<Inner: Encodable>: Encodable {
    let gateway: String
    let type: String
    let messageId: String
    let payload: Inner
}
