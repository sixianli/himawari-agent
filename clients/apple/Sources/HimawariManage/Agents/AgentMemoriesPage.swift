import HimawariDesign
import SwiftUI

struct AgentMemoriesPage: View {
    let store: AgentsStore
    let agentId: String
    @State private var memories: [AgentMemory] = []
    @State private var next: AgentMemoryCursor?
    @State private var loaded = false
    @State private var failed = false
    @State private var undoing: AgentMemoryBatch?
    @State private var undoFailed = false

    var body: some View {
        List {
            let batches = AgentMemoryBatch.grouped(memories)
            if !batches.isEmpty {
                ForEach(batches) { batch in section(batch) }
                if next != nil {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .outsideRowCard()
                        .task(id: next) { await loadMore() }
                }
            } else if failed {
                EmptyStateView(Text(M.loadFailed))
                    .frame(minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            } else if loaded {
                EmptyStateView(Text(M.agentMemoriesEmpty))
                    .frame(minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            }
        }
        .herList(M.agentMemories)
        .task { await reload() }
        .refreshable { await reload() }
        .confirmationDialog(
            M.undoSavedBatch,
            isPresented: Binding(get: { undoing != nil }, set: { if !$0 { undoing = nil } }),
            titleVisibility: .visible,
            presenting: undoing
        ) { batch in
            Button(M.undoSavedBatch, role: .destructive) { undo(batch) }
        } message: { _ in
            Text(M.undoSavedBatchDetail)
        }
        .alert(M.actionFailed, isPresented: $undoFailed) {}
    }

    private func section(_ batch: AgentMemoryBatch) -> some View {
        Section {
            ForEach(batch.memories) { memory in
                NavigationLink(value: HerPage.Page.memoryItem(memory.memoryId)) {
                    Text(memory.text)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                }
            }
            if batch.memories.count == batch.size {
                Button(M.undoSavedBatch, role: .destructive) { undoing = batch }
                    .foregroundStyle(Color.hmDanger)
                    .disabled(store.working)
                    .accessibilityIdentifier("agent-batch-undo")
            }
        } header: {
            Text(M.savedBatch(Timestamp.parse(batch.savedAt), batch.size)).foregroundStyle(Color.hmMuted)
        }
    }

    private func reload() async {
        do {
            let page = try await store.memories(savedBy: agentId, after: nil)
            memories = page.items
            next = page.next
            failed = false
        } catch {
            failed = memories.isEmpty
        }
        loaded = true
    }

    private func loadMore() async {
        guard let cursor = next else { return }
        guard let page = try? await store.memories(savedBy: agentId, after: cursor), next == cursor else { return }
        let known = Set(memories.map(\.id))
        memories += page.items.filter { !known.contains($0.id) }
        next = page.next
    }

    private func undo(_ batch: AgentMemoryBatch) {
        guard let agent = store.agent(agentId) else { return }
        Task {
            do {
                try await store.undo(batch, savedBy: agent)
            } catch {
                undoFailed = true
            }
            await reload()
        }
    }
}
