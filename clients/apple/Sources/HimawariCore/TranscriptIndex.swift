import Foundation

public struct TranscriptIndex: Sendable {
    public static let empty = TranscriptIndex(messages: [], runs: [])

    public let entries: [TranscriptLayout.Entry]
    public let workingRun: ThreadRunSummary?
    public let openRuns: [String]
    private let messages: [ThreadMessage]
    private let runs: [ThreadRunSummary]
    private let runsById: [String: ThreadRunSummary]
    private let entryOfMessage: [String: Int]
    private let lastEntryOfRun: [String: Int]

    public init(messages: [ThreadMessage], runs: [ThreadRunSummary]) {
        self.messages = messages
        self.runs = runs
        entries = TranscriptLayout.entries(messages: messages, runs: runs)
        workingRun = runs.last(where: \.isWorking)
        openRuns = runs.filter { !ProcessLine.terminalRunStatuses.contains($0.status) }.map(\.runId)
        runsById = Dictionary(runs.map { ($0.runId, $0) }, uniquingKeysWith: { first, _ in first })
        var positions: [String: Int] = [:]
        positions.reserveCapacity(messages.count)
        var lastOfRun: [String: Int] = [:]
        for (position, entry) in entries.enumerated() {
            switch entry {
            case let .message(message):
                if positions[message.messageId] == nil { positions[message.messageId] = position }
                if message.role == .agent, let runId = message.runId { lastOfRun[runId] = position }
            case let .process(runId):
                lastOfRun[runId] = position
            }
        }
        entryOfMessage = positions
        lastEntryOfRun = lastOfRun
    }

    public var hasOpenRun: Bool { !openRuns.isEmpty }

    public func covers(messages: [ThreadMessage], runs: [ThreadRunSummary]) -> Bool {
        self.messages == messages && self.runs == runs
    }

    public func run(_ runId: String) -> ThreadRunSummary? {
        runsById[runId]
    }

    public func message(_ messageId: String) -> ThreadMessage? {
        guard let position = entryOfMessage[messageId], case let .message(message) = entries[position] else { return nil }
        return message
    }

    public func lastEntry(ofRun runId: String) -> Int? {
        lastEntryOfRun[runId]
    }
}
