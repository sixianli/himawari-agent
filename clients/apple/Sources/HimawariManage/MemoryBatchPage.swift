import HimawariCore
import HimawariDesign
import SwiftUI

struct MemoryBatchPage: View {
    let store: MemoryStore
    let batchIds: [String]
    var openMemory: (String) -> Void = { _ in }
    let back: () -> Void
    @State private var confirming = false
    @State private var working = false
    @State private var failed = false
    @State private var kept = 0

    struct Row: Hashable {
        let item: MemoryChangeBatch.Item
        let because: String?
        let showsKept: Bool
    }

    var body: some View {
        let batches = batchIds.compactMap { store.changeBatch($0) }
        SettingsPage(title: batches.first.map { M.batchTitle($0.kind) }) {
            if !batches.isEmpty {
                rows(Self.rows(batches, \.writes), label: M.batchChanged, foot: nil)
                rows(Self.rows(batches, \.unsure), label: M.batchUnsure, foot: M.batchUnsureFoot)
                rows(Self.rows(batches, \.stale), label: M.batchStale, foot: M.batchUnsureFoot)
                ruleRows(batches.flatMap { $0.rules ?? [] }, showsKept: batches.allSatisfy(\.undone))
                if batches.allSatisfy(\.undone) {
                    Text(M.batchUndone)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .padding(.horizontal, DesignTokens.Allowance.footInset)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .outsideRowCard()
                } else if batches.contains(where: { $0.canUndo && !$0.undone }) {
                    DestructiveRow(title: M.undoBatch) { confirming = true }
                        .disabled(working)
                }
            } else if store.phase == .loading {
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            } else {
                EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
            }
        }
        .contentMargins(.top, DesignTokens.Allowance.footInset, for: .scrollContent)
        .task { if store.overview == nil { await store.load() } }
        .confirmationDialog(M.undoBatch, isPresented: $confirming, titleVisibility: .visible) {
            Button(M.undoBatch, role: .destructive) { undo() }
        } message: {
            Text(M.undoBatchDetail)
        }
        .alert(M.actionFailed, isPresented: $failed) {}
        .alert(M.batchKept(kept), isPresented: Binding(get: { kept > 0 }, set: { if !$0 { kept = 0; back() } })) {}
    }

    static func rows(_ batches: [MemoryChangeBatch], _ pick: (MemoryChangeBatch) -> [MemoryChangeBatch.Item]) -> [Row] {
        var seen = Set<String>()
        var rows: [Row] = []
        for batch in batches {
            for item in pick(batch) where seen.insert(item.memoryId).inserted {
                rows.append(Row(item: item, because: batch.because.flatMap(M.batchBecause), showsKept: batch.undone))
            }
        }
        return rows
    }

    @ViewBuilder private func rows(_ rows: [Row], label: String, foot: String?) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows, id: \.item.memoryId) { row in
                    if row.item.action == .trashed {
                        BatchItemRow(item: row.item, because: row.because, showsKept: row.showsKept)
                    } else {
                        Button { openMemory(row.item.memoryId) } label: {
                            BatchItemRow(item: row.item, because: row.because, showsKept: row.showsKept)
                        }
                        .buttonStyle(.pressable)
                        .accessibilityHint(M.batchUnsureFoot)
                    }
                }
            } header: {
                Text(label).foregroundStyle(Color.hmMuted)
            } footer: {
                if let foot {
                    Text(foot).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }

    @ViewBuilder private func ruleRows(_ rules: [MemoryChangeBatch.Rule], showsKept: Bool) -> some View {
        if !rules.isEmpty {
            SettingsGroup(label: M.batchRules) {
                ForEach(Array(rules.enumerated()), id: \.offset) { _, rule in
                    BatchRuleRow(rule: rule, showsKept: showsKept)
                }
            }
        }
    }

    private func undo() {
        let batches = batchIds.compactMap { store.changeBatch($0) }.filter { $0.canUndo && !$0.undone }
        guard !batches.isEmpty else { return }
        working = true
        Task {
            defer { working = false }
            do {
                var left = 0
                for batch in batches {
                    left += try await store.undoBatch(batch, reason: M.confirmUndoBatch)
                }
                if left > 0 { kept = left } else { back() }
            } catch {
                failed = true
            }
        }
    }
}

struct BatchRuleRow: View {
    let rule: MemoryChangeBatch.Rule
    let showsKept: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Her.rowSubtitleGap) {
            Text(rule.summary)
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
            Text(detail)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        var parts = [M.batchRuleAction(rule.action)]
        if let before = rule.beforeSummary, before != rule.summary { parts.append(M.batchBefore(before)) }
        if showsKept, rule.isWrite, !rule.undone { parts.append(M.batchItemKept) }
        return parts.joined(separator: " · ")
    }
}

struct BatchItemRow: View {
    let item: MemoryChangeBatch.Item
    var because: String? = nil
    let showsKept: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Her.rowSubtitleGap) {
            Text(item.text ?? M.batchHidden)
                .hmType(SL.rowValue)
                .foregroundStyle(item.text == nil ? Color.hmMuted : Color.hmText)
            Text(detail)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        var parts = [M.batchAction(item.action)]
        if let before = item.beforeText { parts.append(M.batchBefore(before)) }
        if !item.isWrite, let because { parts.append(because) }
        if showsKept, item.isWrite, !item.undone { parts.append(M.batchItemKept) }
        return parts.joined(separator: " · ")
    }
}
