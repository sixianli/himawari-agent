import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionPage: View {
    let store: DoneActionsStore
    let entryId: String
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(store.entry(entryId).map { M.doneActionDetail($0.detail) } ?? M.doneActionsTitle) {
            if let entry = store.entry(entryId) {
                heading(entry)
                facts(entry)
                if let preview = entry.preview {
                    ContentSections(M.doneActionContentLabel, text: preview)
                }
                buttons(entry)
            }
        }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func heading(_ entry: DoneAction) -> some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(entry.target?.text ?? entry.title ?? M.doneActionDetail(entry.detail))
                .font(.title2.weight(.semibold))
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(M.doneActionState(entry))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(DoneActionTone.color(entry))
                .accessibilityIdentifier("done-action-state")
        }
        .padding(.horizontal, SL.groupLabelPadding)
        .outsideRowCard()
    }

    private func facts(_ entry: DoneAction) -> some View {
        Section {
            if let before = entry.target?.before {
                DetailText(M.doneActionBeforeLabel, before)
            }
            DetailFact(entry.memoryChange.map(M.doneActionMemoryWhenLabel) ?? M.doneActionWhenLabel, M.doneActionWhen(entry.at, now: now()))
            if entry.basisNote != nil {
                DetailText(M.doneActionBasisLabel, M.doneActionBasisText(entry))
            } else {
                DetailFact(M.doneActionBasisLabel, M.doneActionBasisText(entry))
            }
            if let task = entry.threadTitle {
                DetailFact(M.doneActionTaskLabel, task)
            }
            if let undoneAt = entry.undoneAt {
                DetailFact(M.doneActionUndoneLabel, M.doneActionWhen(undoneAt, now: now()))
            }
        }
    }

    @ViewBuilder
    private func buttons(_ entry: DoneAction) -> some View {
        let busy = store.working.contains(entry.entryId)
        if entry.canUndo || entry.canWithdraw {
            Section {
                Button {
                    Task { await store.change(entry, entry.canWithdraw ? .withdraw : .undo) }
                } label: {
                    Text(entry.canWithdraw ? M.doneActionUndo : M.doneActionUndoMemory(entry.memoryChange))
                }
                .accessibilityIdentifier("done-action-undo")
            }
            .disabled(busy)
        } else if entry.canTry, !store.tried.contains(entry.entryId) {
            Section {
                Button(M.doneActionTry) {
                    Task { await store.change(entry, .tryUndo) }
                }
                .accessibilityIdentifier("done-action-try")
            } footer: {
                Text(M.doneActionTryNote).foregroundStyle(Color.hmMuted)
            }
            .disabled(busy)
        }
        if store.tried.contains(entry.entryId) {
            noteSection(M.doneActionTried)
        } else if let note = M.doneActionNote(entry) {
            noteSection(note)
        }
    }

    private func noteSection(_ text: String) -> some View {
        Section {
        } footer: {
            Text(text).foregroundStyle(Color.hmMuted)
        }
    }
}
