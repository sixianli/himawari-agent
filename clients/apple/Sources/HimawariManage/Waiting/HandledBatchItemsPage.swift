import HimawariDesign
import SwiftUI

struct HandledBatchItemsPage: View {
    let store: WaitingStore
    let batch: HandledAgentBatch
    let close: () -> Void
    @State private var items: [HandledBatchPage.Item]?
    @State private var failed = false
    @State private var confirming = false

    var body: some View {
        List {
            if let items {
                section(M.savedOnes, items.filter { $0.outcome == .saved })
                section(M.declinedOnes, items.filter { $0.outcome == .declined })
                Section {
                    Button(M.reopenBatch) { confirming = true }
                        .foregroundStyle(Color.hmText)
                        .disabled(store.busy.contains(batch.id))
                        .accessibilityIdentifier("handled-batch-reopen")
                } footer: {
                    if let problem = store.notices[batch.id] {
                        Text(problem).foregroundStyle(Color.hmDanger)
                    }
                }
            } else if failed {
                EmptyStateView(Text(M.loadFailed))
                    .frame(minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            }
        }
        .herList(M.agentSentTitle(batch.name))
        .task(id: batch.id) { await load() }
        .confirmationDialog(M.reopenBatch, isPresented: $confirming, titleVisibility: .visible) {
            Button(M.reopenBatch) {
                Task { if await store.reopen(batch) { close() } }
            }
        } message: {
            Text(M.reopenBatchDetail)
        }
    }

    @ViewBuilder
    private func section(_ title: String, _ items: [HandledBatchPage.Item]) -> some View {
        if !items.isEmpty {
            Section {
                ForEach(items) { item in
                    Text(item.text ?? M.memoryGone)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(item.text == nil ? Color.hmMuted : Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } header: {
                Text(title).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func load() async {
        do {
            items = try await store.items(of: batch)
        } catch {
            if items == nil { failed = true }
        }
    }
}
