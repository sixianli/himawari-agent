import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionsPage: View {
    let store: DoneActionsStore
    let files: OwnerFilesStore
    var now: () -> Date = Date.init
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        SettingsPage(title: M.doneActionsTitle, iconRows: false) {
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
                        .frame(maxWidth: .infinity)
                }
            }
            if store.entries.isEmpty, store.phase == .failed || store.phase == .loaded {
                Section {
                    if store.phase == .failed {
                        LoadFailedState(title: M.doneActionsLoadFailed) { await store.load() }
                    } else {
                        EmptyState(title: M.doneActionsEmpty, systemImage: "clock.arrow.circlepath")
                    }
                }
            }
            if !store.holdChoices.isEmpty {
                hold
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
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
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            Text(M.doneActionTime(entry.createdAt) + " · " + M.doneActionState(entry))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(DoneActionTone.color(entry))
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, SL.rowTextGap)
    }

    private func row(_ batch: DoneActionBatch) -> some View {
        NavigationLink(value: HerPage.Page.doneActionBatch(batch.runId)) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(M.doneActionBatchTitle(batch))
                    .hmType(SL.rowValue)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(M.doneActionTime(batch.createdAt) + (batch.ask.map { " · " + M.doneActionAsked($0) } ?? ""))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(textSize > .large ? nil : 1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, SL.rowTextGap)
        }
        .accessibilityIdentifier("done-action-batch-\(batch.runId)")
    }

    private func chooseHold(_ seconds: Int) {
        Task { @MainActor in
            await store.setHold(seconds)
        }
    }

    private var hold: some View {
        Section {
            LabeledContent(M.doneActionsHoldLabel) {
                Text(M.doneActionsSeconds(store.holdSeconds)).foregroundStyle(Color.hmMuted)
            }
            SegmentPicker(
                selection: Binding<Int>(get: { store.holdSeconds }, set: { chooseHold($0) }),
                options: store.holdChoices.map { ($0, M.doneActionsSeconds($0)) }
            )
            .disabled(store.savingHold)
            .accessibilityIdentifier("done-actions-hold")
        } header: {
            Text(M.doneActionsHoldGroup).foregroundStyle(Color.hmMuted)
        }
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
