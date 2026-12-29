import Foundation

public enum TranscriptLayout {
    public struct Round: Equatable, Sendable {
        public let messageId: String
        public let runId: String
        public let resultId: String?
    }

    public enum Entry: Equatable, Sendable {
        case message(ThreadMessage)
        case process(Round)
    }

    public struct Page: Equatable, Sendable {
        public let entries: [Entry]
        public let quotes: [String: String]
    }

    public static func page(messages: [ThreadMessage], runs: [ThreadRunSummary]) -> Page {
        let asked = Dictionary(messages.enumerated().filter { $0.element.role == .owner }.map { ($0.element.messageId, $0.offset) }, uniquingKeysWith: { first, _ in first })
        var askedBy: [String: String] = [:]
        var rounds: [String: [ThreadRunSummary]] = [:]
        for run in runs {
            guard let question = run.progress?.forMessageId, asked[question] != nil else { continue }
            askedBy[run.runId] = question
            rounds[question, default: []].append(run)
        }
        let answers = answers(messages, askedBy: askedBy)
        let joined = joinedJobs(messages, runs: runs, asked: asked)
        let lastJoined = Dictionary(joined.map { ($0.value, asked[$0.key] ?? 0) }, uniquingKeysWith: max)
        var entries: [Entry] = []
        var quotes: [String: String] = [:]
        var question: String?
        var open: (question: String, position: Int)?
        func close() {
            guard let held = open else { return }
            open = nil
            let far = answers[held.question].map { last in messages[(held.position + 1)..<max(last, held.position + 1)].contains { $0.role == .owner } } ?? false
            guard let run = shown(rounds[held.question] ?? []), let line = run.progress?.line, line != .done || far else { return }
            entries.append(.process(Round(messageId: held.question, runId: run.runId, resultId: line == .done ? answers[held.question].map { messages[$0].messageId } : nil)))
        }
        for (position, message) in messages.enumerated() {
            let answered = message.role == .agent ? message.runId.flatMap { askedBy[$0] } : nil
            if let held = open, answered != held.question { close() }
            if let answered, answered != question, let at = asked[answered], at < position, !continues(answered, at: position, in: messages, askedBy: askedBy) {
                quotes[message.messageId] = answered
            }
            entries.append(.message(message))
            if message.role == .owner {
                let job = joined[message.messageId] ?? message.messageId
                question = job
                if rounds[job] != nil, lastJoined[job].map({ $0 == position }) ?? true { open = (job, position) }
            }
        }
        close()
        return Page(entries: entries, quotes: quotes)
    }

    private static func joinedJobs(_ messages: [ThreadMessage], runs: [ThreadRunSummary], asked: [String: Int]) -> [String: String] {
        var direct: [String: String] = [:]
        for run in runs {
            guard let progress = run.progress, let said = progress.messageId, let at = asked[said] else { continue }
            if run.handedToItsJob, let job = progress.receipt?.jobMessageId, let from = asked[job], from < at {
                direct[said] = job
            } else {
                direct[said] = nil
            }
        }
        var joined: [String: String] = [:]
        for message in messages {
            guard let job = direct[message.messageId] else { continue }
            joined[message.messageId] = joined[job] ?? job
        }
        return joined
    }

    private static func shown(_ rounds: [ThreadRunSummary]) -> ThreadRunSummary? {
        rounds.last { !$0.hasEnded && $0.progress?.line == .waiting } ?? rounds.last(where: \.isUnderWay) ?? rounds.last
    }

    private static func answers(_ messages: [ThreadMessage], askedBy: [String: String]) -> [String: Int] {
        var last: [String: Int] = [:]
        for (position, message) in messages.enumerated() where message.role == .agent {
            if let question = message.runId.flatMap({ askedBy[$0] }) { last[question] = position }
        }
        return last
    }

    private static func continues(_ question: String, at position: Int, in messages: [ThreadMessage], askedBy: [String: String]) -> Bool {
        guard position > 0, messages[position - 1].role == .agent else { return false }
        return messages[position - 1].runId.flatMap { askedBy[$0] } == question
    }
}
