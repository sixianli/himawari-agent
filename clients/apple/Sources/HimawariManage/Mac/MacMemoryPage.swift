#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacMemoryPage: View {
    enum Shown: Hashable {
        case memory(String)
        case batch([String])
        case trash
    }

    let store: MemoryStore
    let opening: MemoryRootView.Opening?
    @State private var selection: Shown?
    @State private var query = ""
    @State private var search = MemoryRootView.SearchState.idle
    @State private var opened = false
    @State private var actionFailed = false

    private var trimmed: String { MemoryRootView.trimmed(query) }

    var body: some View {
        let groups = store.groups(categoryLabel: M.category)
        ListAndDetail(ids(groups), selection: $selection) {
            if trimmed.isEmpty {
                ForEach(groups) { group in
                    Section {
                        ForEach(group.items) { item in
                            ListedRow(Shown.memory(item.memoryId)) { ListedTitle(item.text) }
                        }
                    } header: {
                        ListedHeader(group.label)
                    }
                }
                keeping
            } else {
                ForEach(hits) { hit in
                    ListedRow(Shown.memory(hit.memoryId)) { ListedTitle(hit.text, detail: M.category(hit.category)) }
                }
            }
        } detail: { shown in
            detail(shown)
        } nothing: {
            nothing
        }
        .searchable(text: $query, placement: .toolbar, prompt: Text(M.searchPrompt))
        .toolbar {
            if let overview = store.overview {
                ToolbarItem(placement: .primaryAction) {
                    HStack(spacing: DesignTokens.Mac.toolbarGap) {
                        Text(M.rememberNew)
                            .hmType(DesignTokens.TypeScale.body)
                            .accessibilityHidden(true)
                        ServerSwitch(isOn: !overview.capturePaused, change: setRemembering) {
                            Text(M.rememberNew)
                        }
                        .toggleStyle(.switch)
                        .controlSize(.mini)
                        .labelsHidden()
                    }
                    .padding(.horizontal, DesignTokens.Mac.listPadding)
                }
            }
        }
        .task(id: trimmed) { await runSearch(trimmed) }
        .task {
            await store.load()
            open()
        }
        .onChange(of: opening) {
            opened = false
            open()
        }
        .alert(M.actionFailed, isPresented: $actionFailed) {}
    }

    private var hits: [MemorySearchHit] {
        if case .found(let hits) = search { hits.filter { store.memory($0.memoryId) != nil } } else { [] }
    }

    private func ids(_ groups: [MemoryGroup]) -> [Shown] {
        guard trimmed.isEmpty else { return hits.map { .memory($0.memoryId) } }
        let memories = groups.flatMap(\.items).map { Shown.memory($0.memoryId) }
        let batches = batchLists.map(Shown.batch)
        return memories + batches + (store.trashed.isEmpty ? [] : [.trash])
    }

    private var openedBatch: [String]? {
        if case .batch(let ids) = opening { ids } else { nil }
    }

    private var batchLists: [[String]] {
        let opened = openedBatch.flatMap { ids in ids.contains(where: knows) ? ids : nil }
        return (opened.map { [$0] } ?? []) + tidyUps.map { [$0.id] }.filter { $0 != opened }
    }

    private var tidyUps: [MemoryTidyUpsPage.Row] {
        MemoryTidyUpsPage.rows(batches: store.recentBatches, rechecks: store.recentRechecks)
    }

    private func knows(_ batchId: String) -> Bool { batchWords(batchId) != nil }

    private func batchWords(_ batchId: String) -> String? {
        store.changeBatch(batchId).map(M.batchRow) ?? store.recheck(batchId).map(M.recheckRow) ?? store.fileBatch(batchId).map(M.fileTitle)
    }

    @ViewBuilder
    private var keeping: some View {
        let lists = batchLists
        if !lists.isEmpty {
            Section {
                ForEach(lists, id: \.self) { ids in
                    if let words = ids.lazy.compactMap(batchWords).first {
                        ListedRow(Shown.batch(ids)) { ListedTitle(words) }
                    }
                }
            } header: {
                ListedHeader(M.recentTidyUps)
            }
        }
        if !store.trashed.isEmpty {
            Section {
                ListedRow(Shown.trash) { ListedTitle(M.trashTitle, detail: M.memoryCount(store.trashed.count)) }
            }
        }
    }

    @ViewBuilder
    private var nothing: some View {
        if !trimmed.isEmpty {
            switch search {
            case .idle, .searching: LoadingState()
            case .failed: EmptyStateView(Text(M.searchFailed))
            case .found: ContentUnavailableView.search(text: trimmed)
            }
        } else {
            switch store.phase {
            case .loading: LoadingState()
            case .failed: LoadFailedState(title: M.loadFailed) { await store.load() }
            case .loaded: EmptyStateView(Text(M.nothingRemembered))
            }
        }
    }

    @ViewBuilder
    private func detail(_ shown: Shown) -> some View {
        switch shown {
        case .memory(let id):
            if let item = store.memory(id) {
                MacMemoryDetail(store: store, item: item, openFile: { selection = .batch([$0]) }, perform: perform)
            }
        case .batch(let ids):
            MemoryBatchDestination(store: store, batchIds: ids, openMemory: { selection = .memory($0) }) {}
        case .trash:
            trash
        }
    }

    private var trash: some View {
        DetailPane(M.trashTitle, note: M.trashFoot) {
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                ForEach(store.trashed) { item in
                    TrashRow(item: item, now: Date()) {
                        Task { _ = await perform { try await store.recover(item, reason: M.confirmRecover) } }
                    }
                }
            }
        }
    }

    private func setRemembering(_ on: Bool) async {
        _ = await perform { try await store.setCapturePaused(!on, reason: on ? M.resumeMemory : M.pauseMemory) }
    }

    private func perform(_ action: @MainActor () async throws -> Void) async -> Bool {
        do {
            try await action()
            return true
        } catch {
            actionFailed = true
            return false
        }
    }

    private func open() {
        guard !opened else { return }
        opened = true
        switch opening {
        case .memory(let id), .edit(let id): selection = .memory(id)
        case .batch(let ids): selection = .batch(ids)
        case nil: break
        }
    }

    private func runSearch(_ text: String) async {
        guard !text.isEmpty else {
            search = .idle
            return
        }
        if case .found = search {} else { search = .searching }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        do {
            let hits = try await store.search(text)
            guard !Task.isCancelled else { return }
            search = .found(hits)
        } catch {
            guard !Task.isCancelled else { return }
            search = .failed
        }
    }
}

private struct MacMemoryDetail: View {
    let store: MemoryStore
    let item: MemoryItem
    let openFile: (String) -> Void
    let perform: @MainActor (@MainActor () async throws -> Void) async -> Bool
    @State private var editing = false
    @State private var text = ""
    @State private var saving = false
    @State private var deleting = false
    @FocusState private var focused: Bool

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        DetailPane(item.text) {
            if editing { editor }
            DetailRows {
                DetailRow(M.howKnown, M.basis(store.basis(item)))
                if let date = Timestamp.parse(item.recordedAt) { DetailRow(M.rememberedOn, M.shortDate(date)) }
                DetailRow(M.lastUsed, M.lastUsed(item.lastUsedAt.flatMap(Timestamp.parse)))
            }
            if let batch = store.fileBatch(of: item), let fileName = batch.fileName {
                DetailButtons {
                    Button(fileName) { openFile(batch.batchId) }
                        .help(M.fileStored(batch.itemCount))
                        .accessibilityIdentifier("memory-file-batch")
                }
            }
            earlier
            if !editing {
                DetailButtons {
                    Button(M.edit) { startEditing() }
                        .accessibilityIdentifier("memory.edit")
                    Button(role: .destructive) { deleting = true } label: {
                        Text(M.delete).foregroundStyle(Color.hmDanger)
                    }
                    .accessibilityIdentifier("memory.delete")
                }
            }
        }
        .confirmationDialog(M.delete, isPresented: $deleting, titleVisibility: .visible) {
            Button(M.delete, role: .destructive) {
                Task { _ = await perform { try await store.delete(item, reason: M.confirmDelete) } }
            }
        } message: {
            Text(M.confirmDelete)
        }
        .onAppear { if store.unsavedText(of: item) != nil { startEditing() } }
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
            TextField(M.edit, text: $text, axis: .vertical)
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .hmType(DesignTokens.TypeScale.bubble)
                .focused($focused)
                .onChange(of: text) { _, edited in store.keepUnsaved(edited, of: item) }
                .accessibilityIdentifier("memory.editor")
            DetailButtons {
                Button(M.save) { save() }
                    .prominentButton(.bordered)
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(trimmed.isEmpty || trimmed == item.text || saving)
                Button(M.cancel) {
                    store.forgetUnsaved(item)
                    editing = false
                }
                .keyboardShortcut(.cancelAction)
                .disabled(saving)
            }
        }
    }

    @ViewBuilder
    private var earlier: some View {
        let versions = MemoryStore.previousVersions(of: item)
        if !versions.isEmpty {
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                Text(M.previousVersions)
                    .hmType(DesignTokens.TypeScale.groupLabel)
                    .foregroundStyle(Color.hmMuted)
                ForEach(versions, id: \.historyId) { version in
                    HStack(alignment: .firstTextBaseline, spacing: DesignTokens.Size.rowGap) {
                        ListedTitle(version.text, detail: Timestamp.parse(version.at).map(M.pairedDay), lines: 4)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button(M.useThisVersion) {
                            Task { _ = await perform { try await store.restoreVersion(item, historyId: version.historyId, reason: M.confirmRestoreVersion) } }
                        }
                    }
                }
            }
        }
    }

    private func startEditing() {
        text = store.unsavedText(of: item) ?? item.text
        editing = true
        focused = true
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            if await perform({ try await store.correct(item, text: trimmed, reason: M.confirmEdit) }) {
                store.forgetUnsaved(item)
                editing = false
            }
        }
    }
}
#endif
