import HimawariCore
import HimawariDesign
import SwiftUI

struct NamePage: View {
    let store: PersonalStore
    let back: () -> Void
    @State private var draft: String
    @State private var saving = false
    @State private var failed = false
    @FocusState private var focused: Bool

    init(store: PersonalStore, back: @escaping () -> Void) {
        self.store = store
        self.back = back
        _draft = State(initialValue: store.name ?? "")
    }

    var body: some View {
        GroupedPage(M.nameTitle) {
            Section {
                TextField(M.namePlaceholder, text: $draft)
                    #if os(iOS)
                    .textContentType(.nickname)
                    #endif
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(save)
                    .onChange(of: draft) { _, value in
                        if value.count > PersonalStore.nameLimit { draft = String(value.prefix(PersonalStore.nameLimit)) }
                    }
            } footer: {
                Text(M.nameFooter)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saving {
                    ProgressView()
                } else {
                    Button(M.done, action: save)
                }
            }
        }
        .onAppear { focused = true }
        .onChange(of: store.name) { saved, fresh in
            draft = PersonalStore.nameDraft(draft, saved: saved, fresh: fresh)
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private var changed: Bool {
        PersonalStore.cleanName(draft) != store.name
    }

    private func save() {
        guard !saving else { return }
        guard changed else { return back() }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.setName(draft, reason: M.nameTitle)
                back()
            } catch {
                failed = true
            }
        }
    }
}

struct ModelPage: View {
    let store: PersonalStore
    @State private var query = ""
    @State private var searching = false
    @State private var failed = false

    var body: some View {
        GroupedPage(M.modelRow) {
            if let models = store.models {
                if words.isEmpty {
                    thinking
                    groups(models.usableGroups, priced: models.usable.contains { $0.price != nil })
                    more(models)
                } else {
                    groups(found, priced: false)
                }
            }
        }
        .overlay {
            if !words.isEmpty, found.isEmpty {
                ContentUnavailableView {
                    Label(wholeTitle: M.modelNotFound(words), systemImage: "magnifyingglass")
                } description: {
                    Text(M.modelNotFoundDetail).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .searchable(text: $query, isPresented: $searching, prompt: Text(M.modelSearch))
        .task { await store.refreshModelList() }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var found: [ChatModels.Group] { store.models?.found(words, name: M.modelName) ?? [] }

    @ViewBuilder
    private var thinking: some View {
        if let model = store.model(store.choice.modelRef) {
            Section {
                if model.canSetThinking {
                    Picker(selection: level) {
                        Text(M.automatic).tag(String?.none)
                        ForEach(model.thinkingLevels, id: \.self) { level in
                            Text(M.thinkingLevel(level)).tag(String?.some(level))
                        }
                    } label: {
                        Text(M.thinkingTitle).foregroundStyle(Color.hmText)
                    }
                    .pickerStyle(.menu)
                    .tint(Color.hmMuted)
                    .accessibilityIdentifier("model.thinking")
                } else {
                    LabeledContent {
                        Text(M.thinkingFixed).foregroundStyle(Color.hmMuted)
                    } label: {
                        Text(M.thinkingTitle).foregroundStyle(Color.hmText)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("model.thinking.fixed")
                }
            } footer: {
                Text(M.thinkingNote).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func groups(_ groups: [ChatModels.Group], priced: Bool) -> some View {
        ForEach(groups, id: \.provider) { group in
            Section {
                ForEach(group.models) { model in
                    row(model)
                }
            } header: {
                if let provider = group.provider {
                    Text(provider).textCase(nil).foregroundStyle(Color.hmMuted)
                }
            } footer: {
                if priced, group.provider == groups.last?.provider {
                    Text(M.priceNote).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ model: ChatModel) -> some View {
        if model.unavailable == nil {
            ModelRow(model: model, answeredBy: store.modelJobs?.automatic.name, selected: model.ref == store.choice.modelRef) {
                choose(model)
            }
        } else {
            RefusedModelLink(model: model)
        }
    }

    @ViewBuilder
    private func more(_ models: ChatModels) -> some View {
        let refused = models.options.count - models.usable.count
        if refused > 0 {
            Section {
                NavigationLink(value: HerPage.Page.refusedModels) {
                    HerLinkLabel(title: M.refusedTitle, value: String(refused))
                }
                .accessibilityIdentifier("model.refused")
            }
        }
        if store.modelJobs != nil {
            Section {
                NavigationLink(value: HerPage.Page.modelJobs) {
                    HerLinkLabel(title: M.modelJobsTitle)
                }
                .accessibilityIdentifier("model.jobs")
            }
        }
    }

    private var level: Binding<String?> {
        Binding {
            store.choice.thinkingLevel
        } set: { level in
            save { try await store.chooseThinkingLevel(level) }
        }
    }

    private func choose(_ model: ChatModel) {
        query = ""
        searching = false
        save { try await store.choose(model) }
    }

    private func save(_ change: @escaping @MainActor () async throws -> Void) {
        Task {
            do { try await change() } catch { failed = true }
        }
    }
}

struct ModelRow: View {
    let model: ChatModel
    let answeredBy: String?
    let selected: Bool
    let choose: () -> Void

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 8) {
                LabeledContent {
                    value.foregroundStyle(Color.hmMuted)
                } label: {
                    Text(M.modelName(model)).foregroundStyle(Color.hmText)
                }
                RowIcon(.check, statusColor: .accentColor)
                    .opacity(selected ? 1 : 0)
            }
            .contentShape(Rectangle())
        }
        .rowButton()
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder
    private var value: some View {
        if model.automatic == true {
            if let answeredBy { Text(M.automaticNow(answeredBy)) }
        } else if let price = model.price {
            Text(M.modelPrice(price))
                .monospacedDigit()
                .accessibilityLabel(M.modelPriceSpoken(price))
        }
    }
}

struct RefusedModelLink: View {
    let model: ChatModel

    var body: some View {
        NavigationLink(value: HerPage.Page.refusedModel(model.ref)) {
            LabeledContent {
                Text(M.modelRefused).foregroundStyle(Color.hmMuted)
            } label: {
                Text(M.modelName(model)).foregroundStyle(Color.hmMuted)
            }
            .contentShape(Rectangle())
        }
        .accessibilityIdentifier("model.refused.\(model.ref)")
    }
}

struct DetailLabel: View {
    let title: String
    let detail: String?

    init(_ title: String, detail: String?) {
        self.title = title
        self.detail = detail
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
            if let detail {
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct RefusedModelsPage: View {
    let store: PersonalStore

    var body: some View {
        GroupedPage(M.refusedTitle) {
            ForEach(store.models?.refusedByProvider ?? [], id: \.provider) { group in
                let latest = group.models.compactMap(\.unavailable).max { ($0.foundDate ?? .distantPast) < ($1.foundDate ?? .distantPast) }
                Section {
                    ForEach(group.models) { model in
                        RefusedModelLink(model: model)
                    }
                } header: {
                    Text(group.provider).textCase(nil).foregroundStyle(Color.hmMuted)
                } footer: {
                    if let latest {
                        Text(M.refusedNote(latest)).foregroundStyle(Color.hmMuted)
                    }
                }
                if let link = latest?.link {
                    Section {
                        Link(M.fixAtProvider, destination: link)
                    }
                }
            }
        }
        .task { await store.refreshModelList() }
    }
}

struct RefusedModelPage: View {
    let store: PersonalStore
    let modelRef: String

    var body: some View {
        GroupedPage(store.model(modelRef).map(M.modelName) ?? "") {
            if let model = store.model(modelRef) {
                if let refused = model.unavailable {
                    Section {
                        LabeledContent(M.refusedStatus) {
                            Text(M.refusedStatusValue(refused)).foregroundStyle(Color.hmMuted)
                        }
                        if let found = refused.foundDate {
                            LabeledContent(M.refusedFound) {
                                Text(M.clockTime(found)).foregroundStyle(Color.hmMuted)
                            }
                        }
                        LabeledContent(M.refusedChecked) {
                            if store.rechecking.contains(modelRef) {
                                Text(M.refusedChecking).foregroundStyle(Color.hmMuted)
                            } else if let checked = refused.checkedDate {
                                Text(M.clockTime(checked)).foregroundStyle(Color.hmMuted)
                            }
                        }
                    }
                    if !refused.detail.isEmpty {
                        Section {
                            Text(refused.detail)
                                .font(.footnote)
                                .textSelection(.enabled)
                        } header: {
                            Text(M.providerWords).foregroundStyle(Color.hmMuted)
                        }
                    }
                } else {
                    Section {
                        Label(M.modelName(model), systemImage: "checkmark.circle")
                    }
                }
                Section {
                    Button {
                        Task { await store.recheck(model) }
                    } label: {
                        HStack {
                            Text(M.recheckNow)
                            if store.rechecking.contains(modelRef) {
                                Spacer()
                                ProgressView()
                            }
                        }
                    }
                    .disabled(store.rechecking.contains(modelRef) || model.unavailable == nil)
                    .accessibilityIdentifier("model.refused.recheck")
                }
            }
        }
    }
}
