import HimawariCore
import HimawariDesign
import SwiftUI

struct MemoryItemPage: View {
    let store: MemoryStore
    let memoryId: String
    var opened: MemoryItem? = nil
    let close: () -> Void
    @State private var shown: MemoryItem?
    @State private var failed = false

    var body: some View {
        Group {
            if let item = store.memory(memoryId) ?? shown ?? opened {
                MemoryDetailPage(
                    store: store,
                    shown: item,
                    useVersion: { item, historyId in
                        leave { try await store.restoreVersion(item, historyId: historyId, reason: M.confirmRestoreVersion) }
                    },
                    delete: { item in
                        leave { try await store.delete(item, reason: M.confirmDelete) }
                    },
                    save: { item, text in
                        await perform { try await store.correct(item, text: text, reason: M.confirmEdit) }
                    }
                )
                .onAppear { shown = item }
            } else if store.phase == .loading {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                EmptyStateView(Text(store.phase == .loaded ? M.memoryGone : M.loadFailed))
            }
        }
        .pageBackground()
        .task { if store.memory(memoryId) == nil { await store.load() } }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private func leave(_ action: @escaping () async throws -> Void) {
        Task {
            if await perform(action) { close() }
        }
    }

    private func perform(_ action: () async throws -> Void) async -> Bool {
        do {
            try await action()
            return true
        } catch {
            failed = true
            return false
        }
    }
}

struct MemoryDetailPage: View {
    let store: MemoryStore
    let shown: MemoryItem
    let useVersion: (MemoryItem, Int) -> Void
    let delete: (MemoryItem) -> Void
    let save: (MemoryItem, String) async -> Bool
    @State private var editing = false
    @State private var openFile: String?

    private var item: MemoryItem { store.memory(shown.memoryId) ?? shown }

    var body: some View {
        let item = item
        let versions = MemoryStore.previousVersions(of: item)
        GroupedPage(M.memoryTitle) {
            Section {
                Text(item.text)
                    .font(.body)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("memory-detail-text")
            }
            Section {
                LabeledContent(M.howKnown) {
                    Text(M.basis(store.basis(item))).foregroundStyle(Color.hmMuted)
                }
                if let batch = store.fileBatch(of: item), let fileName = batch.fileName {
                    MemoryRow(text: fileName, detail: M.fileStored(batch.itemCount)) { openFile = batch.batchId }
                        .accessibilityIdentifier("memory-file-batch")
                }
                LabeledContent(M.lastUsed) {
                    Text(M.lastUsed(item.lastUsedAt.flatMap(Timestamp.parse))).foregroundStyle(Color.hmMuted)
                }
            }
            if !versions.isEmpty {
                Section {
                    ForEach(versions, id: \.historyId) { version in
                        Button { useVersion(item, version.historyId) } label: {
                            LabeledContent {
                                Text(M.useThisVersion).foregroundStyle(Color.hmText)
                            } label: {
                                Text(version.text).foregroundStyle(Color.hmText)
                                if let date = Timestamp.parse(version.at) {
                                    Text(M.pairedDay(date)).foregroundStyle(Color.hmMuted)
                                }
                            }
                        }
                    }
                } header: {
                    Text(M.previousVersions).foregroundStyle(Color.hmMuted)
                }
            }
            Section {
                Button(M.edit) { editing = true }
                    .foregroundStyle(Color.hmText)
            }
            Section {
                Button(M.delete, role: .destructive) { delete(item) }
                    .foregroundStyle(Color.hmDanger)
            }
        }
        .navigationDestination(isPresented: $editing) {
            MemoryEditPage(item: item, store: store) { text in await save(item, text) }
        }
        .navigationDestination(item: $openFile) { batchId in
            MemoryFilePage(store: store, batchId: batchId)
        }
    }
}

struct MemoryEditPage: View {
    @State private var text: String
    @State private var saving = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss
    let item: MemoryItem
    let store: MemoryStore
    let save: (String) async -> Bool

    init(item: MemoryItem, store: MemoryStore, save: @escaping (String) async -> Bool) {
        _text = State(initialValue: store.unsavedText(of: item) ?? item.text)
        self.item = item
        self.store = store
        self.save = save
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        GroupedPage(M.edit) {
            Section {
                TextField("", text: $text, axis: .vertical)
                    .foregroundStyle(Color.hmText)
                    .focused($focused)
                    .accessibilityLabel(Text(M.edit))
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saving {
                    ProgressView()
                } else {
                    Button(M.save) {
                        saving = true
                        Task {
                            if await save(trimmed) {
                                store.forgetUnsaved(item)
                                dismiss()
                            }
                            saving = false
                        }
                    }
                    .disabled(trimmed.isEmpty)
                }
            }
        }
        .onAppear { focused = true }
        .onChange(of: text) { _, edited in store.keepUnsaved(edited, of: item) }
    }
}
