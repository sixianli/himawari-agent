import Foundation

public struct RunReadings {
    private struct Read {
        var records: [ExecutionRecord]
        let steps: [ProcessStep]
        let refusal: RunFailure.Refusal?
        let substitution: ModelSubstitution?
    }

    private struct Recalled {
        var records: [ExecutionRecord]
        let conversations: [RecalledConversation]
    }

    private struct Paged {
        var records: [ExecutionRecord]
        let showed: Bool
    }

    private var reads: [String: Read] = [:]
    private var recalled: [String: Recalled] = [:]
    private var pages: [String: Paged] = [:]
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

    func recordsHeld(for runId: String) -> [ExecutionRecord]? {
        reads[runId]?.records
    }

    public mutating func showedAPage(_ runId: String, records: [ExecutionRecord]) -> Bool {
        if let held = pages[runId], held.records == records {
            pages[runId]?.records = records
            return held.showed
        }
        let showed = !ProcessStep.inBrowser(records).isEmpty
        pages[runId] = Paged(records: records, showed: showed)
        return showed
    }

    private mutating func read(_ runId: String, records: [ExecutionRecord]) -> Read {
        if let held = reads[runId], held.records == records {
            reads[runId]?.records = records
            return held
        }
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
        if let held = recalled[runId], held.records == records {
            recalled[runId]?.records = records
            return held.conversations
        }
        worked += 1
        let conversations = RecalledConversation.used(in: records)
        recalled[runId] = Recalled(records: records, conversations: conversations)
        return conversations
    }
}
