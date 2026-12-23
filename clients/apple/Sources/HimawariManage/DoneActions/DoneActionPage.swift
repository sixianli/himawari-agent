import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionPage: View {
    let store: DoneActionsStore
    let entryId: String
    var now: () -> Date = Date.init

    var body: some View {
        SettingsPage(title: store.entry(entryId).map(M.doneActionName) ?? M.doneActionsTitle, iconRows: false) {
            if let entry = store.entry(entryId) {
                thing(entry)
                why(entry)
                action(entry)
            }
        }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func thing(_ entry: DoneAction) -> some View {
        let live = entry.thing?.live ?? true
        return SettingsGroup(label: nil) {
            Text(M.doneActionThingText(entry))
                .hmType(SL.rowValue)
                .foregroundStyle(live ? Color.hmText : Color.hmMuted)
                .strikethrough(!live)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, SL.rowTextGap)
                .accessibilityIdentifier("done-action-thing")
            if let before = entry.thing?.before {
                TimerFact(label: M.doneActionBeforeLabel) {
                    Text(M.doneActionDetail(before))
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if entry.undo == .undone {
                Text(M.doneActionUndoneText(entry))
                    .hmType(SL.rowValue)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("done-action-undone")
            } else {
                ForEach(entry.thing?.facts ?? []) { fact in
                    factRow(fact, timerId: live ? entry.thing?.open?.timerId : nil)
                }
            }
        }
    }

    @ViewBuilder
    private func factRow(_ fact: DoneAction.Fact, timerId: String?) -> some View {
        let value = M.doneActionFactValue(fact)
        if let timerId {
            NavigationLink(value: HerPage.Page.timer(timerId)) {
                LabeledContent(M.doneActionDetail(fact.label), value: value)
            }
            .accessibilityIdentifier("done-action-open")
        } else {
            LabeledContent(M.doneActionDetail(fact.label), value: value)
        }
    }

    @ViewBuilder
    private func why(_ entry: DoneAction) -> some View {
        if entry.source != nil || entry.reason != nil || entry.grant != nil {
            SettingsGroup(label: M.doneActionWhyGroup) {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    if let source = entry.source {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(M.doneActionDetail(source.label))
                                .hmType(SL.rowValue)
                                .foregroundStyle(Color.hmText)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Text(M.doneActionWhen(source.at, now: now()))
                                .hmType(SL.rowValue)
                                .foregroundStyle(Color.hmMuted)
                        }
                    }
                    if let reason = entry.reason {
                        Text(M.doneActionAsked(reason.text))
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let grant = entry.grant {
                        Text(M.doneActionDetail(grant))
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.vertical, SL.rowTextGap)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("done-action-why")
            }
        }
    }

    @ViewBuilder
    private func action(_ entry: DoneAction) -> some View {
        let busy = store.working.contains(entry.entryId)
        if entry.canUndo || entry.canWithdraw {
            Section {
                Button(role: entry.canUndo && entry.undoAction?.destructive == true ? .destructive : nil) {
                    Task { await store.change(entry, entry.canWithdraw ? .withdraw : .undo) }
                } label: {
                    Text(entry.canWithdraw ? M.doneActionUndo : M.doneActionUndoLabel(entry))
                        .frame(maxWidth: .infinity)
                }
                .accessibilityIdentifier("done-action-undo")
            }
            .disabled(busy)
        } else if entry.canTry, !store.tried.contains(entry.entryId) {
            Section {
                Button {
                    Task { await store.change(entry, .tryUndo) }
                } label: {
                    Text(entry.undoAction.map { M.doneActionDetail($0.label) } ?? M.doneActionTry)
                        .frame(maxWidth: .infinity)
                }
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
