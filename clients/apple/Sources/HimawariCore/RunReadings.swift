import Foundation

public struct RunReadings {
    private struct Steps {
        let records: [ExecutionRecord]
        let steps: [ProcessStep]
    }

    private struct Recalled {
        let records: [ExecutionRecord]
        let conversations: [RecalledConversation]
    }

    private var steps: [String: Steps] = [:]
    private var recalled: [String: Recalled] = [:]
    public private(set) var worked = 0

    public init() {}

    public mutating func steps(of runId: String, records: [ExecutionRecord]) -> [ProcessStep] {
        if let held = steps[runId], held.records == records { return held.steps }
        worked += 1
        let read = ProcessStep.all(in: records)
        steps[runId] = Steps(records: records, steps: read)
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
