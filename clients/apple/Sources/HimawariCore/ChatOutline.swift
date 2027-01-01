import Foundation

public struct ChatOutline: Sendable, Equatable {
    public let messages: [ThreadMessage]
    public let runs: [ThreadRunSummary]

    public init(_ detail: ThreadDetail) {
        messages = detail.messages
        runs = detail.runs.map(\.withoutWords)
    }

    public var newestRun: ThreadRunSummary? { runs.last { !$0.inBackground } }

    public var workingRun: ThreadRunSummary? { runs.last { $0.isWorking && !$0.inBackground } }
}

public struct OngoingOutline: Sendable, Equatable {
    public let underWay: [String: Date]
    public let jobs: Int
    public let strip: OngoingWork.Strip?

    public init(_ work: OngoingWork) {
        underWay = Dictionary(work.underWay.flatMap(\.rounds).map { ($0.id, $0.progress.receivedAt) }, uniquingKeysWith: { first, _ in first })
        jobs = work.jobs.count
        strip = work.strip
    }
}

extension ThreadRunSummary {
    var withoutWords: ThreadRunSummary {
        ThreadRunSummary(runId: runId, revision: 0, status: status, progress: progress.map { told in
            RoundProgress(
                messageId: told.messageId,
                forMessageId: told.forMessageId,
                receivedAt: told.receivedAt,
                startedAt: told.startedAt,
                waitedForRunId: told.waitedForRunId,
                inBackground: told.inBackground,
                tookStep: told.tookStep,
                line: told.line.withoutWords,
                receipt: told.receipt,
                foldedInto: told.foldedInto,
                answer: told.answer
            )
        })
    }
}

extension ProcessLine {
    var withoutWords: ProcessLine {
        guard case let .working(doing) = self else { return self }
        return .working(Doing(activity: doing.activity, startedAt: .distantPast))
    }
}
