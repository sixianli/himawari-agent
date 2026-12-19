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
        Form {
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
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .scrollContentBackground(.hidden)
        .himawariScreenBackground()
        .navigationTitle(M.nameTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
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
    let back: () -> Void
    @State private var modelRef: String
    @State private var thinkingLevel: String
    @State private var saving = false
    @State private var failed = false
    @State private var shownRefusal: String?

    init(store: PersonalStore, back: @escaping () -> Void) {
        self.store = store
        self.back = back
        let model = store.chosenModel
        _modelRef = State(initialValue: model?.ref ?? "")
        _thinkingLevel = State(initialValue: model.flatMap(store.thinkingLevel(for:)) ?? "")
    }

    var body: some View {
        Form {
            if let models = store.models {
                Section {
                    ForEach(models.usable) { model in
                        CheckmarkRow(selected: model.ref == modelRef) {
                            modelRef = model.ref
                        } label: {
                            ModelChoiceLabel(model: model)
                        }
                    }
                } footer: {
                    Text(models.options.contains { $0.priceTier != nil || $0.price != nil } ? M.modelFooter + "\n\n" + M.priceNote : M.modelFooter)
                        .foregroundStyle(Color.hmText)
                }
                if let model = selected, model.thinkingLevels.count > 1 {
                    Section {
                        ForEach(model.thinkingLevels, id: \.self) { level in
                            CheckmarkRow(selected: level == thinkingLevel) {
                                thinkingLevel = level
                            } label: {
                                Text(M.thinkingLevel(level))
                            }
                        }
                    } header: {
                        Text(M.thinkingTitle).foregroundStyle(Color.hmText)
                    } footer: {
                        Text(M.thinkingFooter).foregroundStyle(Color.hmText)
                    }
                }
                let refused = models.refusedByProvider
                if !refused.isEmpty {
                    Section {
                        ForEach(refused, id: \.provider) { group in
                            RefusedProviderRow(provider: group.provider, models: group.models)
                            RefusedModelsDisclosure(models: group.models) { shownRefusal = $0.ref }
                        }
                    } header: {
                        Text(M.refusedTitle).foregroundStyle(Color.hmText)
                    } footer: {
                        Text(M.refusedFooter).foregroundStyle(Color.hmText)
                    }
                    .accessibilityIdentifier("model.refused")
                }
            }
        }
        .task { await store.refreshModelList() }
        .sheet(item: Binding(get: { shownRefusal.map(RefusalSheetItem.init) }, set: { shownRefusal = $0?.id })) { item in
            RefusedModelSheet(store: store, modelRef: item.id) { shownRefusal = nil }
                .presentationDetents([.medium, .large])
        }
        .scrollContentBackground(.hidden)
        .himawariScreenBackground()
        .navigationTitle(M.modelTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saving {
                    ProgressView()
                } else {
                    Button(M.done, action: save)
                }
            }
        }
        .onChange(of: modelRef) { _, _ in
            if let model = selected, !model.thinkingLevels.contains(thinkingLevel) {
                thinkingLevel = store.thinkingLevel(for: model) ?? ""
            }
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private var selected: ChatModel? {
        store.models?.options.first { $0.ref == modelRef }
    }

    private var changed: Bool {
        guard let model = selected else { return false }
        let wasSaved = store.preferences?.modelRef != nil
        return !wasSaved || model.ref != store.chosenModel?.ref || thinkingLevel != store.thinkingLevel(for: model)
    }

    private func save() {
        guard !saving else { return }
        guard let model = selected, changed else { return back() }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.setModel(model, thinkingLevel: thinkingLevel.isEmpty ? nil : thinkingLevel, reason: M.modelTitle)
                back()
            } catch {
                failed = true
            }
        }
    }
}

struct CheckmarkRow<Label: View>: View {
    let selected: Bool
    let choose: () -> Void
    @ViewBuilder let label: () -> Label

    var body: some View {
        Button(action: choose) {
            HStack {
                label()
                Spacer(minLength: 8)
                if selected {
                    RowIcon(.check, statusColor: .accentColor)
                }
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(.primary)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ModelChoiceLabel: View {
    let model: ChatModel

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(M.modelName(model))
                if let tier = model.priceTier {
                    Text(M.priceTier(tier))
                        .font(.caption)
                        .foregroundStyle(Color.hmText)
                }
            }
            if let detail = M.modelDetail(model) {
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Color.hmText)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct RefusalSheetItem: Identifiable {
    let id: String
}

struct RefusedProviderRow: View {
    let provider: String
    let models: [ChatModel]

    private var latest: ChatModel.Unavailable? {
        models.compactMap(\.unavailable).max { ($0.checkedDate ?? .distantPast) < ($1.checkedDate ?? .distantPast) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(provider).font(.headline)
            if let refused = latest {
                Text([M.refusalReason(refused.refusal), refused.foundDate.map(M.refusedAt)].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(Color.hmText)
                if let checked = refused.checkedDate {
                    Text(M.lastChecked(checked))
                        .font(.footnote)
                        .foregroundStyle(Color.hmText)
                }
                if let link = refused.link {
                    Link(M.fixAtProvider, destination: link)
                    .padding(.top, 2)
                }
            }
        }
        .padding(.vertical, 4)
    }
}

struct RefusedModelsDisclosure: View {
    let models: [ChatModel]
    let open: (ChatModel) -> Void
    @State private var expanded = false

    var body: some View {
        DisclosureGroup(M.refusedModels(models.count), isExpanded: $expanded) {
            ForEach(models) { model in
                Button { open(model) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(M.modelName(model)).foregroundStyle(Color.hmText)
                        Text(M.refusedTitle).font(.footnote).foregroundStyle(Color.hmText)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier("model.refused.\(model.ref)")
            }
        }
    }
}

struct RefusedModelSheet: View {
    let store: PersonalStore
    let modelRef: String
    let close: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                if let model = store.model(modelRef) {
                    if let refused = model.unavailable {
                        Section {
                            LabeledContent(M.refusedStatus, value: M.refusedStatusValue(refused))
                            if let found = refused.foundDate {
                                LabeledContent(M.refusedFound, value: M.clockTime(found))
                            }
                            LabeledContent(M.refusedChecked) {
                                if store.rechecking.contains(modelRef) {
                                    Text(M.refusedChecking)
                                } else if let checked = refused.checkedDate {
                                    Text(M.clockTime(checked))
                                }
                            }
                        }
                        if !refused.detail.isEmpty {
                            Section(M.providerWords) {
                                Text(refused.detail)
                                    .font(.footnote)
                                    .textSelection(.enabled)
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
            .scrollContentBackground(.hidden)
            .himawariScreenBackground()
            .navigationTitle(store.model(modelRef).map(M.modelName) ?? "")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(M.close, action: close)
                }
            }
        }
    }
}
