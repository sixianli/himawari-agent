import Foundation

public struct TranscriptIndex: Sendable {
    public static let empty = TranscriptIndex(messages: [], runs: [], writing: [])

    public let entries: [TranscriptLayout.Entry]
    public let quotes: [String: String]
    public let latestQuestion: String?
    private let messages: [ThreadMessage]
    private let runs: [ThreadRunSummary]
    public let writing: [String]
    private let matters: [BubbleEntry.Matter]
    private let underTheirQuestion: Set<String>
    private let entryOfWriting: [String: Int]
    private let positionOfRun: [String: Int]
    private let entryOfMessage: [String: Int]
    private let lastSaidByRun: [String: Int]
    private let lineOfQuestion: [String: Int]
    private let lineOfRun: [String: Int]
    private let firstSaidByRun: [String: Int]

    public init(messages: [ThreadMessage], runs: [ThreadRunSummary], writing: [String] = []) {
        self.messages = messages
        self.runs = runs
        self.writing = writing
        let page = TranscriptLayout.page(messages: messages, runs: runs, writing: writing)
        entries = page.entries
        matters = page.matters
        underTheirQuestion = page.underTheirQuestion
        quotes = page.quotes
        latestQuestion = messages.last { $0.role == .owner }?.messageId
        positionOfRun = Dictionary(runs.enumerated().map { ($0.element.runId, $0.offset) }, uniquingKeysWith: { first, _ in first })
        var positions: [String: Int] = [:]
        positions.reserveCapacity(messages.count)
        var said: [String: Int] = [:]
        var firstSaid: [String: Int] = [:]
        for case let (position, .message(message)) in entries.enumerated() {
            if positions[message.messageId] == nil { positions[message.messageId] = position }
            if message.role == .agent, let runId = message.runId {
                said[runId] = position
                if firstSaid[runId] == nil { firstSaid[runId] = position }
            }
        }
        entryOfMessage = positions
        entryOfWriting = Dictionary(entries.enumerated().compactMap { position, entry in
            guard case let .writing(runId) = entry else { return nil }
            return (runId, position)
        }, uniquingKeysWith: { first, _ in first })
        lastSaidByRun = said
        firstSaidByRun = firstSaid
        lineOfRun = Dictionary(entries.enumerated().compactMap { position, entry in
            guard case let .process(round) = entry else { return nil }
            return (round.runId, position)
        }, uniquingKeysWith: { first, _ in first })
        lineOfQuestion = Dictionary(entries.enumerated().compactMap { position, entry in
            guard case let .process(round) = entry else { return nil }
            return (round.messageId, position)
        }, uniquingKeysWith: { first, _ in first })
    }

    public func covers(messages: [ThreadMessage], runs: [ThreadRunSummary], writing: [String] = []) -> Bool {
        self.writing == writing && self.messages == messages && self.runs.elementsEqual(runs) { $0.isPlacedLike($1) }
    }

    public func position(ofRun runId: String) -> Int? {
        positionOfRun[runId]
    }

    public func message(_ messageId: String) -> ThreadMessage? {
        guard let position = entryOfMessage[messageId], case let .message(message) = entries[position] else { return nil }
        return message
    }

    public func placesWriting(ofRun runId: String) -> Bool {
        entryOfWriting[runId] != nil
    }

    public func matter(ofMessage messageId: String) -> BubbleEntry.Matter? {
        entryOfMessage[messageId].map { matters[$0] }
    }

    public func matter(ofLineFor question: String) -> BubbleEntry.Matter? {
        lineOfQuestion[question].map { matters[$0] }
    }

    public func matter(ofRun runId: String) -> BubbleEntry.Matter? {
        (entryOfWriting[runId] ?? lineOfRun[runId] ?? firstSaidByRun[runId]).map { matters[$0] }
    }

    public func staysWithItsQuestion(_ messageId: String) -> Bool {
        underTheirQuestion.contains(messageId)
    }

    public func line(ofRun runId: String) -> (position: Int, round: TranscriptLayout.Round)? {
        guard let position = lineOfRun[runId], case let .process(round) = entries[position] else { return nil }
        return (position, round)
    }

    public func firstAnswer(ofRun runId: String) -> Int? {
        firstSaidByRun[runId]
    }

    public func placeForApproval(of run: ThreadRunSummary) -> Int? {
        run.progress?.forMessageId.flatMap { lineOfQuestion[$0] } ?? lastSaidByRun[run.runId]
    }
}
