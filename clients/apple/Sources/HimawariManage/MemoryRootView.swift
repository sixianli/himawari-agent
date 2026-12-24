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
        case rule(String)
    }

    @State private var store: MemoryStore
    @State private var selected: MemoryItem?
    @State private var selectedRule: RuleSummary?
    @State private var ruleMemory: MemoryItem?
    @State private var editing: MemoryItem?
    @State private var actionFailed = false
    @State private var trashOpen = false
    @State private var tidyUpsOpen = false
    @State private var tidiedBatch: [String]?
    @State private var tidiedMemory: MemoryItem?
    @State private var openBatch: [String]?
    @State private var openingDone = false
    @State private var query = ""
    @State private var search = SearchState.idle
    private let talk: (String) -> Void
    private let opening: Opening?
    private let rulesShownElsewhere: Set<String>

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner, talk: @escaping (String) -> Void) {
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
        _store = State(initialValue: MemoryStore(gateway: gateway))
        self.talk = talk
        opening = nil
        rulesShownElsewhere = []
    }

    init(
        store: MemoryStore,
        opening: Opening? = nil,
        rulesShownElsewhere: Set<String> = [],
        talk: @escaping (String) -> Void = { _ in }
    ) {
        _store = State(initialValue: store)
        self.opening = opening
        self.rulesShownElsewhere = rulesShownElsewhere
        self.talk = talk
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
            memoryDetail(item) { selected = nil }
        }
        .navigationDestination(item: $selectedRule) { rule in
            RuleDetailPage(
                rule: rule,
                respond: { action in respond(rule, action) },
                talk: {
                    selectedRule = nil
                    talk(M.ruleDraft(rule.summary))
                },
                openMemory: { id in ruleMemory = store.memory(id) }
            )
            .navigationDestination(item: $ruleMemory) { item in
                memoryDetail(item) { ruleMemory = nil }
            }
        }
        .navigationDestination(item: $editing) { item in
            MemoryEditPage(item: item, store: store) { text in await save(item, text) }
        }
        .alert(M.actionFailed, isPresented: $actionFailed) {}
        .navigationDestination(isPresented: $trashOpen) {
            MemoryTrashPage(store: store) { trashOpen = false }
        }
        .navigationDestination(isPresented: $tidyUpsOpen) {
            MemoryTidyUpsPage(batches: store.recentBatches) { tidiedBatch = [$0] }
                .navigationDestination(item: $tidiedBatch) { batchIds in
                    MemoryBatchPage(store: store, batchIds: batchIds, openMemory: { tidiedMemory = store.memory($0) }) { tidiedBatch = nil }
                        .navigationDestination(item: $tidiedMemory) { item in
                            memoryDetail(item) { tidiedMemory = nil }
                        }
                }
        }
        .navigationDestination(item: $openBatch) { batchIds in
            MemoryBatchPage(store: store, batchIds: batchIds, openMemory: openMemory) { openBatch = nil }
        }
    }

    private func memoryDetail(_ item: MemoryItem, close: @escaping () -> Void) -> some View {
        MemoryDetailPage(
            store: store,
            shown: item,
            useVersion: { item, historyId in
                Task {
                    if await perform({ try await store.restoreVersion(item, historyId: historyId, reason: M.confirmRestoreVersion) }) { close() }
                }
            },
            delete: { item in
                Task {
                    if await perform({ try await store.delete(item, reason: M.confirmDelete) }) { close() }
                }
            },
            save: save
        )
    }

    private func respond(_ rule: RuleSummary, _ action: String) {
        Task {
            let reason = action == "undo" ? M.confirmUndoRule : M.confirmReconfirmRule
            if await perform({ try await store.respond(rule, action: action, reason: reason) }) { selectedRule = nil }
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
            search = .found(hits.filter { !$0.isRule })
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
        case .rule(let id): selectedRule = store.rule(id)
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
            RememberedList(store: store, rulesShownElsewhere: rulesShownElsewhere, openRule: { selectedRule = $0 }) { selected = $0 }
            Section {
                if let overview = store.overview {
                    ServerSwitch(isOn: !overview.capturePaused, change: setRemembering) {
                        Text(M.rememberNew).foregroundStyle(Color.hmText)
                    }
                }
                if !store.recentBatches.isEmpty {
                    MemoryRow(text: M.recentTidyUps) { tidyUpsOpen = true }
                }
                if !store.trashed.isEmpty {
                    Button { trashOpen = true } label: {
                        SettingsRow(icon: nil, title: M.trashTitle, value: M.memoryCount(store.trashed.count), chevron: true)
                    }
                }
            }
        }
    }

    private func setRemembering(_ on: Bool) async {
        _ = await perform { try await store.setCapturePaused(!on, reason: on ? M.resumeMemory : M.pauseMemory) }
    }
}

struct MemoryTidyUpsPage: View {
    let batches: [MemoryChangeBatch]
    let open: (String) -> Void

    var body: some View {
        GroupedPage(M.recentTidyUps) {
            Section {
                ForEach(batches) { batch in
                    MemoryRow(text: M.batchRow(batch)) { open(batch.batchId) }
                }
            }
        }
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

struct RememberedList: View {
    let store: MemoryStore
    let rulesShownElsewhere: Set<String>
    let openRule: (RuleSummary) -> Void
    let open: (MemoryItem) -> Void

    var body: some View {
        let groups = store.groups(categoryLabel: M.category, rulesShownElsewhere: rulesShownElsewhere)
        if groups.isEmpty {
            EmptyStateView(Text(M.nothingRemembered)).fillsPage()
        }
        ForEach(groups) { group in
            Section {
                ForEach(group.items) { entry in
                    MemoryRow(text: text(entry), detail: detail(entry)) { show(entry) }
                }
            } header: {
                Text(group.label).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func show(_ entry: MemoryEntry) {
        switch entry {
        case .memory(let item): open(item)
        case .rule(let rule): openRule(rule)
        }
    }

    private func text(_ entry: MemoryEntry) -> String {
        switch entry {
        case .memory(let item): item.text
        case .rule(let rule): rule.summary
        }
    }

    private func detail(_ entry: MemoryEntry) -> String {
        switch entry {
        case .memory(let item): detail(store.provenance(item))
        case .rule(let rule): M.ruleState(rule)
        }
    }

    private func detail(_ provenance: MemoryProvenance) -> String {
        switch provenance {
        case .inferred: M.inferred
        case .imported(let source): M.imported(source)
        case .toldBy(let date): M.toldBy(date.map(M.shortDate))
        }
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
