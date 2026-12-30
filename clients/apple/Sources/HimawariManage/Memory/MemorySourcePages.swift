import HimawariDesign
import SwiftUI

struct MemoryFilePage: View {
    let store: MemoryStore
    let batchId: String
    var openMemory: ((String) -> Void)? = nil
    @State private var opened: MemoryItem?
    @State private var confirming = false
    @State private var working = false
    @State private var failed = false

    var body: some View {
        let batch = store.fileBatch(batchId)
        GroupedPage(batch.map(M.fileTitle) ?? M.memoryTitle) {
            if let batch {
                if batch.undone {
                    MemoryPageNote(text: M.fileUndone)
                } else {
                    memories(batch)
                }
            } else {
                MemoryPagePlaceholder(phase: store.phase)
            }
        }
        .task { if store.overview == nil { await store.load() } }
        .navigationDestination(item: $opened) { item in
            MemoryItemPage(store: store, memoryId: item.memoryId, opened: item) { opened = nil }
        }
        .confirmationDialog(M.undoFile, isPresented: $confirming, titleVisibility: .visible) {
            Button(M.undoFile, role: .destructive) { undo() }
        } message: {
            Text(M.undoFileDetail)
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    @ViewBuilder private func memories(_ batch: MemoryImport) -> some View {
        Section {
            ForEach(store.memories(in: batch)) { item in
                MemoryRow(text: item.text) { open(item) }
            }
        } header: {
            Text(M.fileHeader(batch)).foregroundStyle(Color.hmMuted)
        }
        DestructiveRow(title: M.undoFile, consequence: M.undoFileDetail) { confirming = true }
            .disabled(working)
            .accessibilityIdentifier("memory-file-undo")
    }

    private func open(_ item: MemoryItem) {
        if let openMemory { openMemory(item.memoryId) } else { opened = item }
    }

    private func undo() {
        guard let batch = store.fileBatch(batchId), !batch.undone else { return }
        working = true
        Task {
            defer { working = false }
            do {
                try await store.undoFileBatch(batch, reason: M.confirmUndoFile)
            } catch {
                failed = true
            }
        }
    }
}

struct MemoryRecheckPage: View {
    let store: MemoryStore
    let batchId: String
    var openMemory: ((String) -> Void)? = nil
    @State private var opened: MemoryItem?
    @State private var confirming = false
    @State private var working = false
    @State private var failed = false

    var body: some View {
        GroupedPage(M.recheckTitle) {
            if let recheck = store.recheck(batchId) {
                if recheck.undone {
                    MemoryPageNote(text: M.batchUndone)
                } else {
                    memories(recheck)
                }
            } else {
                MemoryPagePlaceholder(phase: store.phase)
            }
        }
        .task { if store.overview == nil { await store.load() } }
        .navigationDestination(item: $opened) { item in
            MemoryItemPage(store: store, memoryId: item.memoryId, opened: item) { opened = nil }
        }
        .confirmationDialog(M.undoBatch, isPresented: $confirming, titleVisibility: .visible) {
            Button(M.undoBatch, role: .destructive) { undo() }
        } message: {
            Text(M.undoRecheckDetail)
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    @ViewBuilder private func memories(_ recheck: MemorySourceRecheck) -> some View {
        Section {
            ForEach(recheck.items) { row($0) }
        } footer: {
            Text(M.recheckFoot).foregroundStyle(Color.hmMuted)
        }
        DestructiveRow(title: M.undoBatch, consequence: M.undoRecheckDetail) { confirming = true }
            .disabled(working)
            .accessibilityIdentifier("memory-recheck-undo")
    }

    @ViewBuilder private func row(_ item: MemorySourceRecheck.Item) -> some View {
        let text = item.text ?? M.batchHidden
        let source = M.origin(MemoryOrigin(named: item.origin))
        if let memory = store.memory(item.memoryId) {
            MemoryRow(text: text, detail: source) { open(memory) }
        } else {
            MemoryRowLabel(text: text, detail: source)
        }
    }

    private func open(_ item: MemoryItem) {
        if let openMemory { openMemory(item.memoryId) } else { opened = item }
    }

    private func undo() {
        guard let recheck = store.recheck(batchId), !recheck.undone else { return }
        working = true
        Task {
            defer { working = false }
            do {
                try await store.undoRecheck(recheck, reason: M.confirmUndoBatch)
            } catch {
                failed = true
            }
        }
    }
}

private struct MemoryPageNote: View {
    let text: String

    var body: some View {
        Section {
        } footer: {
            Text(text).foregroundStyle(Color.hmMuted)
        }
    }
}

private struct MemoryPagePlaceholder: View {
    let phase: MemoryStore.Phase

    var body: some View {
        if phase == .loading {
            LoadingState().fillsPage()
        } else {
            EmptyStateView(Text(M.loadFailed)).fillsPage()
        }
    }
}
