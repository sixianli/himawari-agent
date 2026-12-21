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
    let back: () -> Void
    @State private var modelRef: String
    @State private var thinkingLevel: String
    @State private var saving = false
    @State private var failed = false

    init(store: PersonalStore, back: @escaping () -> Void) {
        self.store = store
        self.back = back
        _modelRef = State(initialValue: store.savedChoice.modelRef)
        _thinkingLevel = State(initialValue: store.savedChoice.thinkingLevel)
    }

    var body: some View {
        Form {
            if let models = store.models {
                Section {
                    ForEach(models.options) { model in
                        CheckmarkRow(selected: model.ref == modelRef) {
                            modelRef = model.ref
                        } label: {
                            ModelChoiceLabel(model: model)
                        }
                    }
                } footer: {
                    Text(models.options.contains { $0.priceTier != nil || $0.price != nil } ? M.modelFooter + " " + M.priceNote : M.modelFooter)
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
                    }
                }
            }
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
        .onChange(of: store.savedChoice) { saved, fresh in
            let shown = ModelChoice(modelRef: modelRef, thinkingLevel: thinkingLevel).following(saved: saved, fresh: fresh)
            modelRef = shown.modelRef
            thinkingLevel = shown.thinkingLevel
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
