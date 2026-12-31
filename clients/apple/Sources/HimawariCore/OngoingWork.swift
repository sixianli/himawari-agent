import Foundation

public struct OngoingRound: Sendable, Equatable, Identifiable {
    public let run: ThreadRunSummary
    public let threadId: String
    public let title: String?
    public let progress: RoundProgress
    public var id: String { run.runId }
    let isWorkOfItsOwn: Bool

    init?(run: ThreadRunSummary, threadId: String, title: String?, inBackground: Bool) {
        guard let progress = run.progress, !run.hasEnded, progress.line.isUnderWay else { return nil }
        self.run = run
        self.threadId = threadId
        self.title = title
        self.progress = progress
        isWorkOfItsOwn = (inBackground || progress.forMessageId == nil) && progress.tookStep != false
    }
}

public struct OngoingJob: Sendable, Equatable, Identifiable {
    public let id: String
    public let question: String?
    public let rounds: [OngoingRound]
    public let matters: [BackgroundWork.Matter]

    public var round: OngoingRound? {
        rounds.last { $0.progress.line == .waiting } ?? rounds.last
    }

    public var title: String? {
        rounds.lazy.compactMap(\.title).first ?? matters.first?.matter
    }

    public var waitingRuns: [String] {
        let own = round.flatMap { $0.progress.line == .waiting ? $0.run.runId : nil }
        let handedOut = matters.flatMap(\.subthreads)
            .filter { $0.status == .open && $0.waitingApproval == true }
            .compactMap { $0.runsNewestFirst.first?.runId }
        return [own].compactMap { $0 } + handedOut
    }

    var isWorkOfItsOwn: Bool {
        !matters.isEmpty || rounds.contains(where: \.isWorkOfItsOwn)
    }

    var startedAt: Date {
        (rounds.map(\.progress.receivedAt) + matters.flatMap(\.subthreads).map(\.openedAt)).min() ?? .distantPast
    }
}

public struct OngoingWork: Sendable, Equatable {
    public enum Strip: Sendable, Equatable {
        case waiting(Int, ofAll: Int?)
        case working(Int)
    }

    public static let none = OngoingWork(work: nil, chat: [], threadId: "")

    public let underWay: [OngoingJob]
    public let jobs: [OngoingJob]
    public let strip: Strip?

    public init(work: BackgroundWork?, chat: [ThreadRunSummary], threadId: String) {
        let known = Set((work?.rounds ?? []).map(\.runId))
        let listed = Dictionary(chat.filter { known.contains($0.runId) }.map { ($0.runId, $0) }, uniquingKeysWith: { first, _ in first })
        let aside = (work?.rounds ?? []).map { OngoingRound(run: $0.run.following(listed[$0.runId]), threadId: $0.threadId, title: $0.title, inBackground: true) }
        let here = chat.filter { !known.contains($0.runId) }.map { OngoingRound(run: $0, threadId: threadId, title: nil, inBackground: $0.inBackground) }
        let rounds = (aside + here).compactMap { $0 }.sorted { $0.progress.receivedAt < $1.progress.receivedAt }

        var roundsOf: [String: [OngoingRound]] = [:]
        var mattersOf: [String: [BackgroundWork.Matter]] = [:]
        var questions: [String: String] = [:]
        for round in rounds {
            let key = round.progress.forMessageId ?? round.id
            if let question = round.progress.forMessageId { questions[key] = question }
            roundsOf[key, default: []].append(round)
        }
        for matter in work?.matters ?? [] where matter.isOpen {
            let question = matter.forMessageId
            let key = question ?? matter.openedByRunIds.first { roundsOf[$0] != nil } ?? "matter:\(matter.id)"
            if let question { questions[key] = question }
            mattersOf[key, default: []].append(matter)
        }
        underWay = Set(roundsOf.keys).union(mattersOf.keys)
            .map { OngoingJob(id: $0, question: questions[$0], rounds: roundsOf[$0] ?? [], matters: mattersOf[$0] ?? []) }
            .sorted { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
        jobs = underWay.filter(\.isWorkOfItsOwn)
        strip = Self.strip(jobs)
    }

    private static func strip(_ jobs: [OngoingJob]) -> Strip? {
        guard !jobs.isEmpty else { return nil }
        let waiting = jobs.filter { !$0.waitingRuns.isEmpty }.count
        guard waiting > 0 else { return .working(jobs.count) }
        return .waiting(waiting, ofAll: jobs.count > waiting ? jobs.count : nil)
    }
}
