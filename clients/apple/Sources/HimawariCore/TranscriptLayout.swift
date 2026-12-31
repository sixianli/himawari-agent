import Foundation

public enum TranscriptLayout {
    public struct Round: Equatable, Sendable {
        public let messageId: String
        public let runId: String
        public let answeredBelow: AnsweredBelow?

        public init(messageId: String, runId: String, answeredBelow: AnsweredBelow? = nil) {
            self.messageId = messageId
            self.runId = runId
            self.answeredBelow = answeredBelow
        }
    }

    public enum AnsweredBelow: Equatable, Sendable {
        case said(messageId: String)
        case writing(runId: String)
    }

    public enum Entry: Equatable, Sendable {
        case message(ThreadMessage)
        case process(Round)
        case writing(runId: String)
    }

    public struct Page: Equatable, Sendable {
        public let entries: [Entry]
        public let quotes: [String: String]
        public let matters: [BubbleEntry.Matter]
        public let underTheirQuestion: Set<String>
    }

    public static func page(messages: [ThreadMessage], runs: [ThreadRunSummary], writing: [String] = []) -> Page {
        var plan = Plan(messages: messages, runs: runs)
        plan.placeAnswers()
        plan.placeWriting(writing)
        return plan.page()
    }

    private struct Plan {
        let messages: [ThreadMessage]
        let asked: [String: Int]
        let runsById: [String: ThreadRunSummary]
        let questionOfRun: [String: String]
        let rounds: [String: [ThreadRunSummary]]
        let joined: [String: String]
        let wordsOf: [String: [Int]]
        var under: [Int: [Entry]] = [:]
        var movedUp: Set<Int> = []
        var below: [Int: String] = [:]
        var writingBelow: [(runId: String, question: String)] = []
        var lastSaidBelow: [String: Int] = [:]
        var latestAnswered = -1
        var answerOfRun: [String: Int] = [:]

        init(messages: [ThreadMessage], runs: [ThreadRunSummary]) {
            self.messages = messages
            let owned = messages.enumerated().filter { $0.element.role == .owner }
            let asked = Dictionary(owned.map { ($0.element.messageId, $0.offset) }, uniquingKeysWith: { first, _ in first })
            var questionOfRun = Dictionary(owned.compactMap { message in message.element.runId.map { ($0, message.element.messageId) } }, uniquingKeysWith: { _, last in last })
            var rounds: [String: [ThreadRunSummary]] = [:]
            for run in runs {
                guard let question = run.progress?.forMessageId, asked[question] != nil else { continue }
                questionOfRun[run.runId] = question
                rounds[question, default: []].append(run)
            }
            let joined = TranscriptLayout.joinedJobs(messages, runs: runs, asked: asked)
            var wordsOf: [String: [Int]] = [:]
            for (position, message) in owned { wordsOf[joined[message.messageId] ?? message.messageId, default: []].append(position) }
            self.asked = asked
            self.questionOfRun = questionOfRun
            self.rounds = rounds
            self.joined = joined
            self.wordsOf = wordsOf
            runsById = Dictionary(runs.map { ($0.runId, $0) }, uniquingKeysWith: { _, last in last })
        }

        private func question(of runId: String?) -> String? {
            runId.flatMap { questionOfRun[$0] }.map { joined[$0] ?? $0 }
        }

        private func lastWords(of question: String, before position: Int) -> Int? {
            wordsOf[question]?.last { $0 < position }
        }

        mutating func placeAnswers() {
            var spokenQuestion: Int?
            for (position, message) in messages.enumerated() {
                if message.role == .owner, message.runId == nil { spokenQuestion = position }
                if message.role == .system, !message.files.isEmpty, let runId = message.runId, let answered = answerOfRun[runId] {
                    follow(answered, at: position)
                    continue
                }
                guard message.role == .agent else { continue }
                guard let runId = message.runId else {
                    if let spokenQuestion { latestAnswered = max(latestAnswered, spokenQuestion) }
                    continue
                }
                guard let question = question(of: runId), let words = lastWords(of: question, before: position) else { continue }
                if message.answersBelow ?? (latestAnswered > words) {
                    below[position] = question
                    lastSaidBelow[question] = position
                } else {
                    movedUp.insert(position)
                    under[words, default: []].append(.message(message))
                }
                answerOfRun[runId] = position
                latestAnswered = max(latestAnswered, asked[question] ?? -1)
            }
        }

        private mutating func follow(_ answer: Int, at position: Int) {
            if let question = below[answer] {
                below[position] = question
            } else if let question = question(of: messages[answer].runId), let words = lastWords(of: question, before: answer) {
                movedUp.insert(position)
                under[words, default: []].append(.message(messages[position]))
            }
        }

        mutating func placeWriting(_ writing: [String]) {
            for runId in writing {
                guard let run = runsById[runId], let question = question(of: runId), let words = wordsOf[question]?.last else { continue }
                if run.progress?.answer?.below ?? (latestAnswered > words) {
                    writingBelow.append((runId, question))
                } else {
                    under[words, default: []].append(.writing(runId: runId))
                }
            }
        }

        private func line(for question: String) -> Round? {
            guard let run = TranscriptLayout.shown(rounds[question] ?? []), let line = run.progress?.line else { return nil }
            if let writing = writingBelow.last(where: { $0.question == question }), writing.runId == run.runId {
                return Round(messageId: question, runId: run.runId, answeredBelow: .writing(runId: writing.runId))
            }
            guard line == .done else { return Round(messageId: question, runId: run.runId) }
            return lastSaidBelow[question].map { Round(messageId: question, runId: run.runId, answeredBelow: .said(messageId: messages[$0].messageId)) }
        }

        func page() -> Page {
            var entries: [Entry] = []
            var matters: [BubbleEntry.Matter] = []
            var quotes: [String: String] = [:]
            var underTheirQuestion: Set<String> = []
            var answering: String?
            func add(_ entry: Entry, _ matter: BubbleEntry.Matter) {
                entries.append(entry)
                matters.append(matter)
            }
            for (position, message) in messages.enumerated() where !movedUp.contains(position) {
                guard message.role == .owner else {
                    let question = below[position]
                    if message.role == .agent, let question, question != answering { quotes[message.messageId] = question }
                    add(.message(message), matter(of: message, answering: question))
                    answering = question
                    continue
                }
                answering = nil
                let question = joined[message.messageId] ?? message.messageId
                add(.message(message), .about(question))
                for answer in under[position] ?? [] {
                    if case let .message(said) = answer { underTheirQuestion.insert(said.messageId) }
                    add(answer, .about(question))
                }
                if wordsOf[question]?.last == position, let line = line(for: question) { add(.process(line), .about(question)) }
            }
            for (runId, question) in writingBelow {
                if question != answering { quotes[runId] = question }
                add(.writing(runId: runId), .about("below:\(question)"))
                answering = question
            }
            return Page(entries: entries, quotes: quotes, matters: matters, underTheirQuestion: underTheirQuestion)
        }

        private func matter(of message: ThreadMessage, answering question: String?) -> BubbleEntry.Matter {
            if let question { return .about("below:\(question)") }
            if message.role == .system { return .about(message.messageId) }
            return message.runId.map { .about("run:\($0)") } ?? .whateverIsAbove
        }
    }

    private static func joinedJobs(_ messages: [ThreadMessage], runs: [ThreadRunSummary], asked: [String: Int]) -> [String: String] {
        var direct: [String: String] = [:]
        for run in runs {
            guard let progress = run.progress, let said = progress.messageId, let at = asked[said] else { continue }
            let job = progress.foldedInto ?? (run.handedToItsJob ? progress.receipt?.jobMessageId : nil)
            if let job, let from = asked[job], from < at {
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
}
