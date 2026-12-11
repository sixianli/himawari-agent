import HimawariCore
import HimawariDesign
import SwiftUI

struct MemoryBatchPage: View {
    let store: MemoryStore
    let batchId: String
    let back: () -> Void
    @State private var confirming = false
    @State private var working = false
    @State private var failed = false
    @State private var kept = 0

    var body: some View {
        let batch = store.changeBatch(batchId)
        SettingsPage(title: batch.map { M.batchTitle($0.kind) }) {
            if let batch {
                rows(batch.writes, label: M.batchChanged)
                rows(batch.unsure, label: M.batchUnsure)
                rows(batch.stale, label: M.batchStale)
                ruleRows(batch.rules ?? [], showsKept: batch.undone)
                if batch.undone {
                    Text(M.batchUndone)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .padding(.horizontal, DesignTokens.Allowance.footInset)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .outsideRowCard()
                } else if batch.canUndo {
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

    @ViewBuilder private func rows(_ items: [MemoryChangeBatch.Item], label: String) -> some View {
        if !items.isEmpty {
            SettingsGroup(label: label) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    BatchItemRow(item: item, showsKept: store.changeBatch(batchId)?.undone == true)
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
        guard let batch = store.changeBatch(batchId) else { return }
        working = true
        Task {
            defer { working = false }
            do {
                let left = try await store.undoBatch(batch, reason: M.confirmUndoBatch)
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
        if showsKept, item.isWrite, !item.undone { parts.append(M.batchItemKept) }
        return parts.joined(separator: " · ")
    }
}
