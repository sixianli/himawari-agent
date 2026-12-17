import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionBatchPage: View {
    let store: DoneActionsStore
    let runId: String
    var now: () -> Date = Date.init

    var body: some View {
        let batch = store.batch(runId)
        SettingsPage(title: batch.map(M.doneActionBatchTitle) ?? M.doneActionsTitle, iconRows: false) {
            if let batch {
                heading(batch)
                ForEach([DoneAction.MemoryChange.forgotten, .updated, .saved], id: \.self) { change in
                    section(batch.entries(change), change: change)
                }
                buttons(batch)
            }
        }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func heading(_ batch: DoneActionBatch) -> some View {
        Text(M.doneActionBatchWhen(batch, now: now()))
            .hmType(DesignTokens.TypeScale.body)
            .foregroundStyle(Color.hmMuted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, SL.groupLabelPadding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .outsideRowCard()
    }

    @ViewBuilder
    private func section(_ entries: [DoneAction], change: DoneAction.MemoryChange) -> some View {
        if !entries.isEmpty {
            SettingsGroup(label: M.doneActionBatchSection(change)) {
                ForEach(entries) { entry in
                    row(entry)
                }
            }
        }
    }

    private func row(_ entry: DoneAction) -> some View {
        NavigationLink(value: HerPage.Page.doneAction(entry.entryId)) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(entry.target?.text ?? M.doneActionMemoryHidden)
                    .hmType(SL.rowValue)
                    .foregroundStyle(entry.target == nil ? Color.hmMuted : Color.hmText)
                    .lineLimit(3)
                if let before = entry.target?.before {
                    Text(M.batchBefore(before))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(2)
                }
                if let state = M.doneActionMemoryState(entry) {
                    Text(state)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(DoneActionTone.color(entry))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, SL.rowTextGap)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if entry.canUndo {
                Button(M.doneActionUndoShort(entry.memoryChange)) {
                    Task { await store.change(entry, .undo) }
                }
                .tint(Color.hmLink)
            }
        }
        .contextMenu {
            if entry.canUndo {
                Button {
                    Task { await store.change(entry, .undo) }
                } label: {
                    Label(M.doneActionUndoMemory(entry.memoryChange), systemImage: "arrow.uturn.backward")
                }
            }
        }
        .accessibilityIdentifier("done-action-\(entry.entryId)")
    }

    @ViewBuilder
    private func buttons(_ batch: DoneActionBatch) -> some View {
        if !batch.undoable.isEmpty {
            Section {
                Button {
                    Task { await store.undoAll(batch) }
                } label: {
                    Text(M.doneActionUndoAll(batch)).frame(maxWidth: .infinity)
                }
                .disabled(batch.undoable.contains { store.working.contains($0.entryId) })
                .accessibilityIdentifier("done-action-batch-undo")
            } footer: {
                why(batch)
            }
        } else {
            Section {
            } footer: {
                why(batch)
            }
        }
    }

    @ViewBuilder
    private func why(_ batch: DoneActionBatch) -> some View {
        if let note = batch.entries.lazy.compactMap(\.basisNote).first {
            TimersNote(text: M.doneActionWhyLabel + note.text(for: Locale.preferredLanguages))
        }
    }
}
