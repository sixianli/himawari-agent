import HimawariCore
import HimawariDesign
import SwiftUI

public struct MemoryRootView: View {
    enum SearchState: Equatable {
        case idle
        case searching
        case found([MemorySearchHit])
        case failed
    }

    enum Opening: Equatable {
        case memory(String)
        case edit(String)
        case batch([String])
    }

    @State private var store: MemoryStore
    @State private var selected: MemoryItem?
    @State private var editing: MemoryItem?
    @State private var actionFailed = false
    @State private var openTopic: String?
    @State private var trashOpen = false
    @State private var tidyUpsOpen = false
    @State private var openBatch: [String]?
    @State private var openingDone = false
    @State private var query = ""
    @State private var search = SearchState.idle
    private let opening: Opening?

    init(store: MemoryStore, opening: Opening? = nil) {
        _store = State(initialValue: store)
        self.opening = opening
    }

    public var body: some View {
        GroupedPage(M.memoryTitle) {
            if Self.trimmed(query).isEmpty {
                content
            } else {
                MemorySearchList(store: store, query: Self.trimmed(query), state: search) { selected = $0 }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.load() }
        .pageSearch(text: $query, prompt: M.searchPrompt)
        .task(id: Self.trimmed(query)) { await runSearch(Self.trimmed(query)) }
        .task {
            await store.load()
            if !openingDone {
                openingDone = true
                open(opening)
            }
        }
        .navigationDestination(item: $selected) { item in
            MemoryItemPage(store: store, memoryId: item.memoryId, opened: item) { selected = nil }
        }
        .navigationDestination(item: $editing) { item in
            MemoryEditPage(item: item, store: store) { text in await save(item, text) }
        }
        .alert(M.actionFailed, isPresented: $actionFailed) {}
        .navigationDestination(item: $openTopic) { category in
            MemoryTopicPage(store: store, category: category)
        }
        .navigationDestination(isPresented: $trashOpen) {
            MemoryTrashPage(store: store) { trashOpen = false }
        }
        .navigationDestination(isPresented: $tidyUpsOpen) {
            MemoryTidyUpsPage(store: store)
        }
        .navigationDestination(item: $openBatch) { batchIds in
            MemoryBatchDestination(store: store, batchIds: batchIds, openMemory: openMemory) { openBatch = nil }
        }
    }

    static func trimmed(_ query: String) -> String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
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

    private func open(_ opening: Opening?) {
        let memories = store.overview?.memories ?? []
        switch opening {
        case .memory(let id): selected = memories.first { $0.memoryId == id }
        case .edit(let id): editing = memories.first { $0.memoryId == id }
        case .batch(let ids): openBatch = ids
        case nil: break
        }
    }

    private func openMemory(_ memoryId: String) {
        selected = store.overview?.memories.first { $0.memoryId == memoryId }
    }

    private func save(_ item: MemoryItem, _ text: String) async -> Bool {
        await perform { try await store.correct(item, text: text, reason: M.confirmEdit) }
    }

    private func perform(_ action: () async throws -> Void) async -> Bool {
        do {
            try await action()
            return true
        } catch {
            actionFailed = true
            return false
        }
    }

    @ViewBuilder private var content: some View {
        switch store.phase {
        case .loading:
            LoadingState().fillsPage()
        case .failed:
            EmptyStateView(Text(M.loadFailed)).fillsPage()
        case .loaded:
            if let overview = store.overview {
                Section {
                    ServerSwitch(isOn: !overview.capturePaused, change: setRemembering) {
                        Text(M.rememberNew).foregroundStyle(Color.hmText)
                    }
                }
            }
            topics
            keeping
        }
    }

    @ViewBuilder private var topics: some View {
        let topics = store.topics
        if topics.isEmpty {
            EmptyStateView(Text(M.nothingRemembered)).fillsPage()
        } else {
            Section {
                ForEach(topics) { topic in
                    MemoryCountRow(title: M.category(topic.category), count: topic.items.count) { openTopic = topic.category }
                        .accessibilityIdentifier("memory.topic.\(topic.category)")
                }
            }
        }
    }

    @ViewBuilder private var keeping: some View {
        let tidied = !store.recentBatches.isEmpty || !store.recentRechecks.isEmpty
        if tidied || !store.trashed.isEmpty {
            Section {
                if !store.trashed.isEmpty {
                    MemoryCountRow(title: M.trashTitle, count: store.trashed.count) { trashOpen = true }
                        .accessibilityIdentifier("memory.trash")
                }
                if tidied {
                    MemoryRow(text: M.recentTidyUps) { tidyUpsOpen = true }
                }
            }
        }
    }

    private func setRemembering(_ on: Bool) async {
        _ = await perform { try await store.setCapturePaused(!on, reason: on ? M.resumeMemory : M.pauseMemory) }
    }
}

struct MemoryBatchDestination: View {
    let store: MemoryStore
    let batchIds: [String]
    let openMemory: (String) -> Void
    let back: () -> Void

    var body: some View {
        if let batchId = batchIds.first, store.fileBatch(batchId) != nil {
            MemoryFilePage(store: store, batchId: batchId, openMemory: openMemory)
        } else if let batchId = batchIds.first, store.recheck(batchId) != nil {
            MemoryRecheckPage(store: store, batchId: batchId, openMemory: openMemory)
        } else {
            MemoryBatchPage(store: store, batchIds: batchIds, openMemory: openMemory, back: back)
        }
    }
}

struct MemoryTidyUpsPage: View {
    struct Row: Equatable, Identifiable {
        let id: String
        let text: String
        let finishedAt: String
    }

    let store: MemoryStore
    @State private var openBatch: [String]?
    @State private var openMemory: MemoryItem?

    var body: some View {
        GroupedPage(M.recentTidyUps) {
            switch store.phase {
            case .loading:
                LoadingState().fillsPage()
            case .failed:
                EmptyStateView(Text(M.loadFailed)).fillsPage()
            case .loaded:
                let rows = Self.rows(batches: store.recentBatches, rechecks: store.recentRechecks)
                if rows.isEmpty {
                    EmptyStateView(Text(M.noTidyUps)).fillsPage()
                } else {
                    Section {
                        ForEach(rows) { row in
                            MemoryRow(text: row.text) { openBatch = [row.id] }
                        }
                    }
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .navigationDestination(item: $openBatch) { batchIds in
            MemoryBatchDestination(store: store, batchIds: batchIds, openMemory: { openMemory = store.memory($0) }) { openBatch = nil }
                .navigationDestination(item: $openMemory) { item in
                    MemoryItemPage(store: store, memoryId: item.memoryId, opened: item) { openMemory = nil }
                }
        }
    }

    static func rows(batches: [MemoryChangeBatch], rechecks: [MemorySourceRecheck]) -> [Row] {
        let changed = batches.map { Row(id: $0.batchId, text: M.batchRow($0), finishedAt: $0.finishedAt) }
        let checked = rechecks.map { Row(id: $0.batchId, text: M.recheckRow($0), finishedAt: $0.finishedAt) }
        return (changed + checked).sorted { $0.finishedAt > $1.finishedAt }
    }
}

struct MemorySearchList: View {
    let store: MemoryStore
    let query: String
    let state: MemoryRootView.SearchState
    let openMemory: (MemoryItem) -> Void

    var body: some View {
        switch state {
        case .idle, .searching:
            LoadingState().fillsPage()
        case .failed:
            EmptyStateView(Text(M.searchFailed)).fillsPage()
        case .found(let hits) where hits.isEmpty:
            EmptyStateView(Text(M.noSearchResults(query))).fillsPage()
        case .found(let hits):
            Section {
                ForEach(hits) { row($0) }
            }
        }
    }

    @ViewBuilder private func row(_ hit: MemorySearchHit) -> some View {
        let detail = M.category(hit.category)
        if let item = store.memory(hit.memoryId) {
            MemoryRow(text: hit.text, detail: detail) { openMemory(item) }
        } else {
            MemoryRowLabel(text: hit.text, detail: detail)
        }
    }
}

struct MemoryTopicPage: View {
    let store: MemoryStore
    let category: String
    @State private var opened: MemoryItem?

    var body: some View {
        GroupedPage(M.category(category)) {
            switch store.phase {
            case .loading:
                LoadingState().fillsPage()
            case .failed:
                EmptyStateView(Text(M.loadFailed)).fillsPage()
            case .loaded:
                memories(MemoryOrganizer.groups(inTopic: store.topic(category)?.items ?? []))
            }
        }
        .refreshable { await store.load() }
        .task { if store.overview == nil { await store.load() } }
        .navigationDestination(item: $opened) { item in
            MemoryItemPage(store: store, memoryId: item.memoryId, opened: item) { opened = nil }
        }
    }

    @ViewBuilder private func memories(_ groups: [MemoryGroup]) -> some View {
        if groups.isEmpty {
            EmptyStateView(Text(M.topicEmpty)).fillsPage()
        }
        ForEach(groups) { group in
            Section {
                ForEach(group.items) { item in
                    MemoryRow(text: item.text, detail: M.provenance(store.provenance(item))) { opened = item }
                }
            } header: {
                if groups.count > 1, !group.label.isEmpty {
                    Text(group.label).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }
}

struct MemoryCountRow: View {
    let title: String
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            SettingsRow(icon: nil, title: title, value: M.memoryCount(count), chevron: true)
        }
        .rowButton()
    }
}

struct MemoryRow: View {
    let text: String
    var detail: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: SL.rowGap) {
                MemoryRowLabel(text: text, detail: detail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RowChevron()
            }
            .contentShape(Rectangle())
        }
        .rowButton()
    }
}

struct MemoryRowLabel: View {
    private static let shownLines = 3

    let text: String
    var detail: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(text)
                .foregroundStyle(Color.hmText)
                .lineLimit(Self.shownLines)
            if let detail {
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }
}
