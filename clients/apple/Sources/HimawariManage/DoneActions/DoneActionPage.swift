import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionPage: View {
    let store: DoneActionsStore
    let entryId: String
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(store.entry(entryId).map(M.doneActionName) ?? M.doneActionsTitle) {
            if let entry = store.entry(entryId) {
                thing(entry)
                if let sent = entry.structuredPreview {
                    ContentSections(M.doneActionContentLabel, text: sent)
                }
                why(entry)
                action(entry)
            }
        }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func thing(_ entry: DoneAction) -> some View {
        let live = entry.thing?.live ?? true
        return Section {
            Text(M.doneActionThingText(entry))
                .foregroundStyle(live ? Color.hmText : Color.hmMuted)
                .strikethrough(!live)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("done-action-thing")
            if let before = entry.thing?.before {
                DetailText(M.doneActionBeforeLabel, M.doneActionDetail(before))
            }
            if entry.undo == .undone {
                Text(M.doneActionUndoneText(entry))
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
        let line = DetailFact(M.doneActionDetail(fact.label), M.doneActionFactValue(fact))
        if let timerId {
            NavigationLink(value: HerPage.Page.timer(timerId)) { line }
                .accessibilityIdentifier("done-action-open")
        } else {
            line
        }
    }

    @ViewBuilder
    private func why(_ entry: DoneAction) -> some View {
        if entry.source != nil || entry.reason != nil || entry.grant != nil {
            Section {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    if let source = entry.source {
                        DetailFact(M.doneActionDetail(source.label), M.doneActionWhen(source.at, now: now()))
                    }
                    if let reason = entry.reason {
                        whyLine(M.doneActionAsked(reason.text))
                    }
                    if let grant = entry.grant {
                        whyLine(M.doneActionDetail(grant))
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("done-action-why")
            } header: {
                Text(M.doneActionWhyGroup).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func whyLine(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Color.hmMuted)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func action(_ entry: DoneAction) -> some View {
        let busy = store.working.contains(entry.entryId)
        if entry.canUndo || entry.canWithdraw {
            let removes = entry.canUndo && entry.undoAction?.destructive == true
            Section {
                Button(role: removes ? .destructive : nil) {
                    Task { await store.change(entry, entry.canWithdraw ? .withdraw : .undo) }
                } label: {
                    Text(entry.canWithdraw ? M.doneActionUndo : M.doneActionUndoLabel(entry))
                        .foregroundStyle(removes ? Color.hmDanger : Color.hmText)
                }
                .accessibilityIdentifier("done-action-undo")
            }
            .disabled(busy)
        } else if entry.canTry, !store.tried.contains(entry.entryId) {
            Section {
                Button(entry.undoAction.map { M.doneActionDetail($0.label) } ?? M.doneActionTry) {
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
        } else if entry.undo == .changed {
            changedSection(entry)
        } else if let note = M.doneActionNote(entry) {
            noteSection(note)
        }
    }

    private func changedSection(_ entry: DoneAction) -> some View {
        Section {
            if let note = M.doneActionNote(entry) {
                Text(note)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("done-action-changed")
            }
            if let later = store.laterChange(than: entry) {
                NavigationLink(M.doneActionLater, value: HerPage.Page.of(later))
                    .accessibilityIdentifier("done-action-later")
            }
        }
    }

    private func noteSection(_ text: String) -> some View {
        Section {
        } footer: {
            Text(text).foregroundStyle(Color.hmMuted)
        }
    }
}

extension HerPage.Page {
    static func of(_ entry: DoneAction) -> HerPage.Page {
        entry.changedFileId == nil ? .doneAction(entry.entryId) : .doneActionFile(entry.entryId)
    }
}
