import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionPage: View {
    let store: DoneActionsStore
    let entryId: String
    var now: () -> Date = Date.init

    var body: some View {
        SettingsPage(title: store.entry(entryId).map { M.doneActionDetail($0.detail) } ?? M.doneActionsTitle, iconRows: false) {
            if let entry = store.entry(entryId) {
                heading(entry)
                facts(entry)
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
        SettingsGroup(label: nil) {
            if let before = entry.target?.before {
                TimerFact(label: M.doneActionBeforeLabel) {
                    Text(before)
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            LabeledContent(entry.memoryChange.map(M.doneActionMemoryWhenLabel) ?? M.doneActionWhenLabel, value: M.doneActionWhen(entry.at, now: now()))
            if entry.basisNote != nil {
                TimerFact(label: M.doneActionBasisLabel) {
                    Text(M.doneActionBasisText(entry))
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                LabeledContent(M.doneActionBasisLabel, value: M.doneActionBasisText(entry))
            }
            if let task = entry.threadTitle {
                LabeledContent(M.doneActionTaskLabel, value: task)
            }
            if let undoneAt = entry.undoneAt {
                LabeledContent(M.doneActionUndoneLabel, value: M.doneActionWhen(undoneAt, now: now()))
            }
            if let preview = entry.preview {
                TimerFact(label: M.doneActionContentLabel) {
                    Text(preview)
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                }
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
                    Label {
                        Text(entry.canWithdraw ? M.doneActionUndo : M.doneActionUndoMemory(entry.memoryChange))
                    } icon: {
                        RowIcon(.arrowBackUp)
                    }
                    .frame(maxWidth: .infinity)
                }
                .accessibilityIdentifier("done-action-undo")
            }
            .disabled(busy)
        } else if entry.canTry, !store.tried.contains(entry.entryId) {
            Section {
                Button(M.doneActionTry) {
                    Task { await store.change(entry, .tryUndo) }
                }
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("done-action-try")
            } footer: {
                TimersNote(text: M.doneActionTryNote)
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
            TimersNote(text: text)
        }
    }
}
