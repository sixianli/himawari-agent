import HimawariCore
import HimawariDesign
import SwiftUI

struct WorkSettingsPage: View {
    let store: WorkSettingsStore

    var body: some View {
        List {
            Section {
                ForEach(store.items) { item in
                    NavigationLink(value: HerPage.Page.workSetting(item.key)) {
                        HerLinkLabel(title: item.label.shown, value: M.workSettingValue(item.value, item.unitLabel.shown))
                    }
                }
            } footer: {
                Text(M.workSettingsFooter).foregroundStyle(Color.hmText)
            }
        }
        .herList(M.workSettingsTitle)
        .task { await store.load() }
        .refreshable { await store.load() }
    }
}

struct WorkSettingPage: View {
    let store: WorkSettingsStore
    let key: String
    let back: () -> Void
    @State private var draft = ""
    @State private var saving = false
    @State private var failed = false
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            if let item = store.item(key) {
                Section {
                    LabeledContent {
                        Text(item.unitLabel.shown).foregroundStyle(Color.hmMuted)
                    } label: {
                        TextField(item.label.shown, text: $draft)
                            #if os(iOS)
                            .keyboardType(.numberPad)
                            #endif
                            .focused($focused)
                            .monospacedDigit()
                    }
                } footer: {
                    Text(item.description.shown + "\n\n" + M.workSettingRange(item.minimum, item.maximum, item.unitLabel.shown))
                        .foregroundStyle(valid(item) || draft.isEmpty ? Color.hmText : Color.hmSun)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if item.overridden {
                    Section {
                        Button(M.workSettingReset(item.defaultValue, item.unitLabel.shown)) { save(item, nil) }
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .himawariScreenBackground()
        .navigationTitle(store.item(key)?.label.shown ?? M.workSettingsTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saving {
                    ProgressView()
                } else if let item = store.item(key) {
                    Button(M.done) { save(item, Int(draft)) }
                        .disabled(!valid(item))
                }
            }
        }
        .task {
            if store.item(key) == nil { await store.load() }
            draft = store.item(key).map { String($0.value) } ?? ""
            focused = true
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private func valid(_ item: WorkSetting) -> Bool {
        guard let value = Int(draft) else { return false }
        return (item.minimum...item.maximum).contains(value)
    }

    private func save(_ item: WorkSetting, _ value: Int?) {
        guard !saving else { return }
        if let value, value == item.value { return back() }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.set(item.key, to: value, reason: item.label.shown)
                back()
            } catch {
                failed = true
            }
        }
    }
}
