import Foundation

public struct RunReadings {
    private struct Line {
        let records: [ExecutionRecord]?
        let status: String
        let line: ProcessLine?
    }

    private struct Recalled {
        let records: [ExecutionRecord]
        let conversations: [RecalledConversation]
    }

    private var lines: [String: Line] = [:]
    private var recalled: [String: Recalled] = [:]
    public private(set) var worked = 0

    public init() {}

    public mutating func line(of runId: String, records: [ExecutionRecord]?, status: String) -> ProcessLine? {
        if let held = lines[runId], held.status == status, held.records == records { return held.line }
        worked += 1
        let line = TranscriptLayout.line(records: records, runStatus: status)
        lines[runId] = Line(records: records, status: status, line: line)
        return line
    }

    public mutating func recalledConversations(of runId: String, records: [ExecutionRecord]) -> [RecalledConversation] {
        if let held = recalled[runId], held.records == records { return held.conversations }
        worked += 1
        let conversations = RecalledConversation.used(in: records)
        recalled[runId] = Recalled(records: records, conversations: conversations)
        return conversations
    }
}
