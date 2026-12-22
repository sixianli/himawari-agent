import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionsPage: View {
    let store: DoneActionsStore
    let files: OwnerFilesStore
    var now: () -> Date = Date.init
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        GroupedPage(M.doneActionsTitle) {
            ForEach(store.groups(now: now())) { group in
                SettingsGroup(label: group.entries.first.map { SystemDate.day($0.createdAt, now: now()) }) {
                    ForEach(group.rows) { item in
                        switch item {
                        case let .single(entry): row(entry)
                        case let .memories(batch): row(batch)
                        }
                    }
                }
            }
            if store.more {
                Section {
                    Button(M.doneActionsLoadMore) { Task { await store.loadMore() } }
                }
            }
        }
        .overlay { emptyState }
        .refreshable { await store.load() }
        .task { await store.load() }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    @ViewBuilder
    private var emptyState: some View {
        if store.entries.isEmpty {
            switch store.phase {
            case .loading: LoadingState()
            case .loaded: EmptyState(title: M.doneActionsEmpty, systemImage: "clock.arrow.circlepath")
            default: LoadFailedState(title: M.doneActionsLoadFailed) { await store.load() }
            }
        }
    }

    private func row(_ entry: DoneAction) -> some View {
        NavigationLink(value: entry.changedFileId == nil ? HerPage.Page.doneAction(entry.entryId) : HerPage.Page.doneActionFile(entry.entryId)) {
            HStack(spacing: 12) {
                rowText(entry)
                if let fileId = entry.changedFileId {
                    DoneActionFileCounts(files: files, fileId: fileId)
                }
            }
        }
        .accessibilityIdentifier("done-action-\(entry.entryId)")
    }

    private func rowText(_ entry: DoneAction) -> some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(entry.title ?? M.doneActionDetail(entry.detail))
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            Text([M.doneActionTime(entry.createdAt), M.doneActionRowState(entry)].compactMap { $0 }.joined(separator: " · "))
                .font(.subheadline)
                .foregroundStyle(entry.undo == .available ? Color.hmMuted : DoneActionTone.color(entry))
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ batch: DoneActionBatch) -> some View {
        NavigationLink(value: HerPage.Page.doneActionBatch(batch.runId)) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(M.doneActionBatchTitle(batch))
                        .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(M.doneActionTime(batch.createdAt) + (batch.ask.map { " · " + M.doneActionAsked($0) } ?? ""))
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(textSize > .large ? nil : 1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("done-action-batch-\(batch.runId)")
    }
}

enum DoneActionTone {
    static func color(_ entry: DoneAction) -> Color {
        switch entry.undo {
        case .available, .attempt, .withdrawable: Color.hmLink
        case .changed, .gone, .failed: Color.hmDanger
        default: Color.hmMuted
        }
    }
}
