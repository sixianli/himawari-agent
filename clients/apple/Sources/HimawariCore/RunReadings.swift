import Foundation

public struct RunReadings {
    private struct Line {
        let records: [ExecutionRecord]?
        let status: String
        let line: ProcessLine?
        let substitution: ModelSubstitution?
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
        reading(of: runId, records: records, status: status).line
    }

    public mutating func substitution(of runId: String, records: [ExecutionRecord]?, status: String) -> ModelSubstitution? {
        reading(of: runId, records: records, status: status).substitution
    }

    private mutating func reading(of runId: String, records: [ExecutionRecord]?, status: String) -> Line {
        if let held = lines[runId], held.status == status, held.records == records { return held }
        worked += 1
        let read = Line(
            records: records,
            status: status,
            line: TranscriptLayout.line(records: records, runStatus: status),
            substitution: ModelSubstitution.last(in: records ?? [])
        )
        lines[runId] = read
        return read
    }

    public mutating func recalledConversations(of runId: String, records: [ExecutionRecord]) -> [RecalledConversation] {
        if let held = recalled[runId], held.records == records { return held.conversations }
        worked += 1
        let conversations = RecalledConversation.used(in: records)
        recalled[runId] = Recalled(records: records, conversations: conversations)
        return conversations
    }
}
