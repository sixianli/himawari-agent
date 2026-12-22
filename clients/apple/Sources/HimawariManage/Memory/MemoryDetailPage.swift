import HimawariDesign
import SwiftUI

struct MemoryDetailPage: View {
    let store: MemoryStore
    let shown: MemoryItem
    let useVersion: (MemoryItem, Int) -> Void
    let delete: (MemoryItem) -> Void
    let save: (MemoryItem, String) async -> Bool
    @State private var editing = false

    private var item: MemoryItem { store.memory(shown.memoryId) ?? shown }

    var body: some View {
        let item = item
        let versions = MemoryStore.previousVersions(of: item)
        List {
            Section {
                Text(item.text)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("memory-detail-text")
            }
            Section {
                LabeledContent(M.howKnown) {
                    Text(M.basis(store.basis(item))).foregroundStyle(Color.hmMuted)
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
        .herList(M.memoryTitle)
        .navigationDestination(isPresented: $editing) {
            MemoryEditPage(item: item, store: store) { text in await save(item, text) }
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
        List {
            Section {
                TextField("", text: $text, axis: .vertical)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .focused($focused)
                    .accessibilityLabel(Text(M.edit))
            }
        }
        .herList(M.edit)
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
