#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacDoneActionsPage: View {
    let store: DoneActionsStore
    let files: OwnerFilesStore
    var now: () -> Date = Date.init
    @State private var selection: String?
    @State private var changedFile: DoneAction?

    var body: some View {
        let groups = store.groups(now: now())
        ListAndDetail(groups.flatMap(\.rows).map(\.id), selection: $selection) {
            ForEach(groups) { group in
                Section {
                    ForEach(group.rows) { row in
                        ListedRow(row.id) { label(row) }
                    }
                } header: {
                    ListedHeader(group.entries.first.map { SystemDate.day($0.createdAt, now: now()) } ?? "")
                }
            }
            if store.more {
                Button(M.doneActionsLoadMore) { Task { await store.loadMore() } }
            }
        } detail: { id in
            switch groups.flatMap(\.rows).first(where: { $0.id == id }) {
            case let .single(entry):
                if changedFile?.entryId == entry.entryId {
                    PaneStack(close: { changedFile = nil }) {
                        DoneActionFilePage(store: store, files: files, entryId: entry.entryId, offersLater: false)
                    }
                } else {
                    detail(entry)
                }
            case let .memories(batch): detail(batch)
            case nil: EmptyView()
            }
        } nothing: {
            nothing
        }
        .task { await store.load() }
        .onChange(of: selection) { changedFile = nil }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func show(_ entry: DoneAction) {
        selection = store.groups(now: now()).flatMap(\.rows).first { $0.holds(entry.entryId) }?.id
    }

    @ViewBuilder
    private var nothing: some View {
        switch store.phase {
        case .loading: LoadingState()
        case .loaded: EmptyState(title: M.doneActionsEmpty, systemImage: "clock.arrow.circlepath")
        default: LoadFailedState(title: M.doneActionsLoadFailed) { await store.load() }
        }
    }

    @ViewBuilder
    private func label(_ row: DoneActionRow) -> some View {
        switch row {
        case let .single(entry):
            HStack(spacing: DesignTokens.Size.rowGap) {
                ListedTitle(
                    entry.title ?? M.doneActionDetail(entry.detail),
                    detail: M.doneActionTime(entry.createdAt) + (M.doneActionListStatus(entry).map { " · " + $0 } ?? "")
                )
                if let fileId = entry.changedFileId {
                    Spacer(minLength: 0)
                    DoneActionFileCounts(files: files, fileId: fileId)
                }
            }
        case let .memories(batch):
            ListedTitle(M.doneActionBatchTitle(batch), detail: M.doneActionTime(batch.createdAt) + (batch.ask.map { " · " + M.doneActionAsked($0) } ?? ""))
        }
    }

    private func detail(_ entry: DoneAction) -> some View {
        DetailPane(M.doneActionThingText(entry), note: M.doneActionWhen(entry.createdAt, now: now())) {
            if entry.undo == .undone {
                Text(M.doneActionUndoneText(entry))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmMuted)
            }
            DetailRows {
                if let before = entry.thing?.before {
                    DetailRow(M.doneActionBeforeLabel, M.doneActionDetail(before))
                }
                if entry.undo != .undone {
                    ForEach(entry.thing?.facts ?? []) { fact in
                        DetailRow(M.doneActionDetail(fact.label), M.doneActionFactValue(fact))
                    }
                }
                if entry.reason != nil || entry.source != nil {
                    DetailRow(
                        entry.source.map { M.doneActionDetail($0.label) } ?? M.doneActionWhyGroup,
                        entry.reason.map { M.doneActionAsked($0.text) } ?? entry.source.map { M.doneActionWhen($0.at, now: now()) } ?? ""
                    )
                }
                if let grant = entry.grant {
                    DetailRow(M.doneActionGrantLabel, M.doneActionDetail(grant))
                }
            }
            if let sent = entry.structuredPreview {
                DetailSections { ContentSections(M.doneActionContentLabel, text: sent) }
            }
            DetailButtons { buttons(entry) }
            if let note = store.tried.contains(entry.entryId) ? M.doneActionTried : M.doneActionNote(entry) ?? (entry.canTry ? M.doneActionTryNote : nil) {
                Text(note)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }

    @ViewBuilder
    private func buttons(_ entry: DoneAction) -> some View {
        let busy = store.working.contains(entry.entryId)
        if entry.changedFileId != nil {
            Button(M.heldViewChanges) { changedFile = entry }
        }
        if let later = store.laterChange(than: entry) {
            Button(M.doneActionLater) { show(later) }
                .accessibilityIdentifier("done-action-later")
        }
        if entry.canUndo || entry.canWithdraw {
            let removes = entry.canUndo && entry.undoAction?.destructive == true
            Button(role: removes ? .destructive : nil) {
                Task { await store.change(entry, entry.canWithdraw ? .withdraw : .undo) }
            } label: {
                Text(entry.canWithdraw ? M.doneActionUndo : M.doneActionUndoLabel(entry))
                    .foregroundStyle(removes ? Color.hmDanger : Color.hmText)
            }
            .disabled(busy)
            .accessibilityIdentifier("done-action-undo")
        } else if entry.canTry, !store.tried.contains(entry.entryId) {
            Button(entry.undoAction.map { M.doneActionDetail($0.label) } ?? M.doneActionTry) {
                Task { await store.change(entry, .tryUndo) }
            }
            .disabled(busy)
            .accessibilityIdentifier("done-action-try")
        }
    }

    private func detail(_ batch: DoneActionBatch) -> some View {
        DetailPane(M.doneActionBatchTitle(batch), note: M.doneActionBatchWhen(batch, now: now())) {
            ForEach([DoneAction.MemoryChange.forgotten, .updated, .saved], id: \.self) { change in
                let entries = batch.entries(change)
                if !entries.isEmpty {
                    VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                        Text(M.doneActionBatchSection(change))
                            .hmType(DesignTokens.TypeScale.groupLabel)
                            .foregroundStyle(Color.hmMuted)
                        ForEach(entries) { memory($0) }
                    }
                }
            }
            if !batch.undoable.isEmpty {
                DetailButtons {
                    Button(M.doneActionUndoAll(batch)) { Task { await store.undoAll(batch) } }
                        .disabled(batch.undoable.contains { store.working.contains($0.entryId) })
                        .accessibilityIdentifier("done-action-batch-undo")
                }
            }
            if batch.entries.contains(where: { $0.grant == nil }) {
                Text(M.doneActionWhy)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func memory(_ entry: DoneAction) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DesignTokens.Size.rowGap) {
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(entry.thing.map { M.doneActionDetail($0.text) } ?? M.doneActionMemoryHidden)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(entry.thing == nil ? Color.hmMuted : Color.hmText)
                    .textSelection(.enabled)
                if let before = entry.thing?.before {
                    Text(M.batchBefore(M.doneActionDetail(before)))
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
                if let state = M.doneActionMemoryState(entry) {
                    Text(state)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if entry.canUndo {
                Button(M.doneActionUndoShort(entry.memoryChange)) {
                    Task { await store.change(entry, .undo) }
                }
                .disabled(store.working.contains(entry.entryId))
                .accessibilityLabel(M.doneActionUndoLabel(entry))
            }
        }
    }
}
#endif
