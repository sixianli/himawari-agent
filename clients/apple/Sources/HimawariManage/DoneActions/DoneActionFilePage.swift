import HimawariCore
import HimawariDesign
import SwiftUI

struct DoneActionFileCounts: View {
    let files: OwnerFilesStore
    let fileId: String
    @State private var diff: OwnerFileDiff?

    var body: some View {
        ZStack {
            if let diff, diff.kind == .lines {
                DiffCounts(added: diff.added, removed: diff.removed)
            }
        }
        .task(id: fileId) {
            guard diff == nil else { return }
            diff = await files.changeCounts(ofFileId: fileId)
        }
    }
}

struct DoneActionFilePage: View {
    let store: DoneActionsStore
    let files: OwnerFilesStore
    let entryId: String
    var offersLater = true
    @State private var file: OwnerFile?
    @State private var failed = false

    var body: some View {
        Group {
            if let file {
                FileChangesPage(store: files, file: file, base: nil, offersScope: true)
            } else if failed {
                UnavailableState(M.diffLoadFailed, systemImage: "exclamationmark.triangle")
            } else {
                ProgressView()
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let entry = store.entry(entryId) {
                DoneActionUndoBar(store: store, entry: entry, offersLater: offersLater).pinnedBar("done-action.undo")
            }
        }
        .task(id: entryId) {
            guard file == nil, let fileId = store.entry(entryId)?.changedFileId else {
                if file == nil { failed = true }
                return
            }
            if let found = try? await files.file(id: fileId) { file = found } else { failed = true }
        }
        .alert(M.doneActionChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }
}

struct DoneActionUndoBar: View {
    let store: DoneActionsStore
    let entry: DoneAction
    var hint: String? = nil
    var offersLater = false

    var body: some View {
        if entry.canUndo {
            VStack(spacing: 4) {
                if entry.undo == .failed {
                    Text(M.doneActionState(entry))
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                        .accessibilityIdentifier("done-action-state")
                }
                Button {
                    Task { await store.change(entry, .undo) }
                } label: {
                    Text(M.doneActionFileUndo)
                        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .disabled(store.working.contains(entry.entryId))
                .accessibilityIdentifier("done-action-file-undo")
                if let hint {
                    Text(hint)
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.horizontal)
            .padding(.vertical, 8)
            .background(.bar)
        } else if entry.undo != .none {
            VStack(spacing: 4) {
                Text(M.doneActionState(entry))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmMuted)
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                    .accessibilityIdentifier("done-action-state")
                if offersLater, let later = store.laterChange(than: entry) {
                    NavigationLink(value: HerPage.Page.of(later)) {
                        Text(M.doneActionLater)
                            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .padding(.horizontal)
                    .padding(.bottom, 8)
                    .accessibilityIdentifier("done-action-later")
                }
            }
            .background(.bar)
        }
    }
}
