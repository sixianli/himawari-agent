import Foundation

public struct RunReadings {
    private struct Read {
        let records: [ExecutionRecord]
        let steps: [ProcessStep]
        let refusal: RunFailure.Refusal?
        let substitution: ModelSubstitution?
    }

    private struct Recalled {
        let records: [ExecutionRecord]
        let conversations: [RecalledConversation]
    }

    private var reads: [String: Read] = [:]
    private var recalled: [String: Recalled] = [:]
    public private(set) var worked = 0

    public init() {}

    public mutating func steps(of runId: String, records: [ExecutionRecord]) -> [ProcessStep] {
        read(runId, records: records).steps
    }

    public mutating func refusal(of runId: String, records: [ExecutionRecord]) -> RunFailure.Refusal? {
        read(runId, records: records).refusal
    }

    public mutating func substitution(of runId: String, records: [ExecutionRecord]) -> ModelSubstitution? {
        read(runId, records: records).substitution
    }

    private mutating func read(_ runId: String, records: [ExecutionRecord]) -> Read {
        if let held = reads[runId], held.records == records { return held }
        worked += 1
        let read = Read(
            records: records,
            steps: ProcessStep.all(in: records),
            refusal: RunFailure.refusal(in: records),
            substitution: ModelSubstitution.last(in: records)
        )
        reads[runId] = read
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
