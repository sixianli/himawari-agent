import HimawariCore
import SwiftUI

@MainActor
final class StepResultVisit {
    private var asked: [String: Set<String>] = [:]

    func take(_ itemIds: [String], of runId: String) -> [String] {
        let fresh = itemIds.filter { !asked[runId, default: []].contains($0) }
        asked[runId, default: []].formUnion(fresh)
        return fresh
    }
}

extension ChatStore {
    func readStepResults(ofRun runId: String, in threadId: String, visit: StepResultVisit) {
        guard !frozen else { return }
        let missing = steps(ofRun: runId).filter { $0.canHaveResult && stepResults[runId]?[$0.id] == nil && writingSteps[runId]?.contains($0.id) != true }
        let itemIds = visit.take(missing.map(\.id), of: runId)
        guard !itemIds.isEmpty else { return }
        writingSteps[runId, default: []].formUnion(itemIds)
        Task { await fillStepResults(itemIds, ofRun: runId, in: threadId) }
    }

    private func fillStepResults(_ itemIds: [String], ofRun runId: String, in threadId: String) async {
        let kept = await withTaskGroup(of: [StepResult]?.self) { group in
            for batch in itemIds.inBatches(of: DeviceAPI.stepResultsPerRead) {
                group.addTask { await self.askForStepResults(batch, ofRun: runId, in: threadId, write: false) }
            }
            var reachable = true
            for await results in group {
                guard let results else { reachable = false; continue }
                keep(results, ofRun: runId)
            }
            return reachable
        }
        let unwritten = kept ? itemIds.filter { stepResults[runId]?[$0] == nil } : []
        settle(itemIds.filter { !unwritten.contains($0) }, ofRun: runId)
        await withTaskGroup(of: (batch: [String], results: [StepResult]?).self) { group in
            for batch in unwritten.inBatches(of: DeviceAPI.stepsWrittenAtOnce) {
                group.addTask { (batch, await self.askForStepResults(batch, ofRun: runId, in: threadId, write: true)) }
            }
            for await (batch, results) in group {
                keep(results ?? [], ofRun: runId)
                settle(batch, ofRun: runId)
            }
        }
    }

    private func askForStepResults(_ itemIds: [String], ofRun runId: String, in threadId: String, write: Bool) async -> [StepResult]? {
        try? await api.stepResults(threadId: threadId, runId: runId, locale: answerLocale, itemIds: itemIds, write: write)
    }

    private func keep(_ results: [StepResult], ofRun runId: String) {
        guard !results.isEmpty else { return }
        stepResults[runId, default: [:]].merge(results.map { ($0.itemId, $0) }) { $1 }
    }

    private func settle(_ itemIds: [String], ofRun runId: String) {
        writingSteps[runId]?.subtract(itemIds)
    }
}

private extension Array {
    func inBatches(of size: Int) -> [[Element]] {
        stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}

struct StepResultRun: Hashable {
    let runId: String
    let threadId: String
}

private struct ReadsStepResults: ViewModifier {
    struct Wanted: Equatable {
        let run: StepResultRun
        let finished: [String]
    }

    let store: ChatStore
    let runs: [StepResultRun]
    @State private var visit = StepResultVisit()

    func body(content: Content) -> some View {
        let wanted = runs.map { run in Wanted(run: run, finished: store.steps(ofRun: run.runId).filter(\.canHaveResult).map(\.id)) }
        content.task(id: wanted) {
            for run in runs { store.readStepResults(ofRun: run.runId, in: run.threadId, visit: visit) }
        }
    }
}

extension View {
    func readsStepResults(of runs: [StepResultRun], from store: ChatStore) -> some View {
        modifier(ReadsStepResults(store: store, runs: runs))
    }
}
