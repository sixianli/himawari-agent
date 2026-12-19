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
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if Self.trimmed(query).isEmpty {
                    content
                } else {
                    MemorySearchList(store: store, query: Self.trimmed(query), state: search) { selected = $0 }
                }
            }
            .padding(.horizontal, DesignTokens.Size.pagePaddingX)
            .padding(.top, 8)
            .padding(.bottom, DesignTokens.Size.sheetPaddingBottom)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.load() }
        .himawariScreenBackground()
        .navigationTitle(M.memoryTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.large)
        #endif
        .searchable(text: $query, prompt: Text(M.searchPrompt))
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
            MemoryEditPage(original: item.text) { text in await save(item, text) }
        }
        .alert(M.actionFailed, isPresented: $actionFailed) {}
        .navigationDestination(isPresented: $trashOpen) {
            MemoryTrashPage(store: store) { trashOpen = false }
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
            ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
        case .failed:
            EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
        case .loaded:
            if let overview = store.overview {
                Toggle(isOn: Binding(get: { !overview.capturePaused }, set: { setRemembering($0) })) {
                    Text(M.rememberNew).foregroundStyle(Color.hmText)
                }
                .himawariCard()
            }
            RecentBatchesList(batches: store.recentBatches) { openBatch = [$0] }
            RememberedList(
                store: store,
                rulesShownElsewhere: rulesShownElsewhere,
                openTrash: { trashOpen = true },
                openRule: { selectedRule = $0 }
            ) { selected = $0 }
        }
    }

    private func setRemembering(_ on: Bool) {
        Task {
            _ = await perform { try await store.setCapturePaused(!on, reason: on ? M.resumeMemory : M.pauseMemory) }
        }
    }
}

struct RecentBatchesList: View {
    let batches: [MemoryChangeBatch]
    let open: (String) -> Void

    var body: some View {
        if !batches.isEmpty {
            GroupedSection(Text(M.recentTidyUps)) {
                ForEach(Array(batches.enumerated()), id: \.element.id) { index, batch in
                    Button { open(batch.batchId) } label: {
                        MemoryRow(text: M.batchRow(batch), detail: nil, opens: true)
                    }
                    .buttonStyle(.pressable)
                    if index < batches.count - 1 { RowSeparator() }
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
            ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
        case .failed:
            EmptyStateView(Text(M.searchFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
        case .found(let hits) where hits.isEmpty:
            EmptyStateView(Text(M.noSearchResults(query))).frame(minHeight: DesignTokens.Size.emptyMinHeight)
        case .found(let hits):
            GroupedSection {
                ForEach(Array(hits.enumerated()), id: \.element.id) { index, hit in
                    row(hit)
                    if index < hits.count - 1 { RowSeparator() }
                }
            }
        }
    }

    @ViewBuilder private func row(_ hit: MemorySearchHit) -> some View {
        let detail = M.category(hit.category)
        if let item = store.memory(hit.memoryId) {
            Button { openMemory(item) } label: { MemoryRow(text: hit.text, detail: detail, opens: true) }
                .buttonStyle(.pressable)
        } else {
            MemoryRow(text: hit.text, detail: detail)
        }
    }
}

struct RememberedList: View {
    let store: MemoryStore
    let rulesShownElsewhere: Set<String>
    let openTrash: () -> Void
    let openRule: (RuleSummary) -> Void
    let open: (MemoryItem) -> Void

    var body: some View {
        let groups = store.groups(categoryLabel: M.category, rulesShownElsewhere: rulesShownElsewhere)
        let trashed = store.trashed.count
        if groups.isEmpty && trashed == 0 {
            EmptyStateView(Text(M.nothingRemembered)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
        } else {
            VStack(alignment: .leading, spacing: 24) {
                ForEach(groups) { group in
                    GroupedSection(Text(group.label)) {
                        ForEach(Array(group.items.enumerated()), id: \.element.id) { index, entry in
                            Button {
                                switch entry {
                                case .memory(let item): open(item)
                                case .rule(let rule): openRule(rule)
                                }
                            } label: {
                                switch entry {
                                case .memory(let item): MemoryRow(text: item.text, detail: detail(store.provenance(item)), opens: true)
                                case .rule(let rule): MemoryRow(text: rule.summary, detail: M.ruleState(rule), opens: true)
                                }
                            }
                            .buttonStyle(.pressable)
                            if index < group.items.count - 1 { RowSeparator() }
                        }
                    }
                }
                if trashed > 0 {
                    GroupedSection {
                        Button(action: openTrash) {
                            MemoryRow(text: M.trashRow(trashed), detail: nil, opens: true)
                        }
                        .buttonStyle(.pressable)
                    }
                }
            }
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
    let detail: String?
    var opens = false

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(text)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, DesignTokens.Size.rowGap)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}
