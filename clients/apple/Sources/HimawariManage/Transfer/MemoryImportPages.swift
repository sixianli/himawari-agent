import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

struct MemoryImportPastePage: View {
    let store: MemoryImportStore
    let openPreview: () -> Void
    let back: () -> Void
    @State private var pasted = ""
    @State private var copied = false

    var body: some View {
        SettingsPage(title: M.importSource(.assistant)) {
            SettingsGroup(label: M.aiStep1) {
                Text(M.aiPrompt)
                    .foregroundStyle(Color.hmText)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(action: copy) {
                    SettingsRow(icon: nil, title: M.copyPrompt, value: copied ? M.copied : nil)
                }
            }
            SettingsGroup(label: M.aiStep2) {
                TextEditor(text: $pasted)
                    .scrollContentBackground(.hidden)
                    .fillsPage()
                    .accessibilityLabel(M.aiStep2)
            }
            Button {
                let text = pasted
                openPreview()
                Task { await store.paste(text, name: M.importSource(.assistant), reason: M.confirmImportPasted) }
            } label: {
                Text(M.importPasted)
            }
            .prominentButton(.bordered)
            .controlSize(.large)
            .buttonSizing(.flexible)
            .disabled(pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .outsideRowCard()
        }
    }

    private func copy() {
        #if canImport(UIKit)
        UIPasteboard.general.string = M.aiPrompt
        #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(M.aiPrompt, forType: .string)
        #endif
        copied = true
    }
}

struct MemoryImportPreviewPage: View {
    let store: MemoryImportStore
    let finish: () -> Void
    let back: () -> Void
    @State private var failed = false

    var body: some View {
        SettingsPage(title: M.importGroup) {
            content
        }
        .toolbar {
            if store.phase == .preview {
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.importCommit(store.chosen.count)) {
                        Task { failed = !(await store.commit(reason: M.confirmImport(store.chosen.count))) }
                    }
                    .disabled(store.chosen.isEmpty)
                }
            }
            if isDone {
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.done, action: finish)
                }
            }
        }
        .alert(M.actionFailed, isPresented: $failed) {}
    }

    private var isDone: Bool {
        if case .done = store.phase { return true }
        return false
    }

    @ViewBuilder private var content: some View {
        switch store.phase {
        case .idle, .reading, .importing:
            VStack(spacing: SL.groupGap) {
                LoadingState()
                if store.phase == .reading {
                    Text(M.importReading)
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                        .multilineTextAlignment(.center)
                }
            }
            .fillsPage()
        case .preview:
            SettingsGroup(label: M.importSummary(found: store.found, shown: store.items.count, on: store.chosen.count)) {
                ForEach(store.items) { item in
                    ImportItemRow(item: item) { store.toggle(item) }
                }
            }
        case .done(let count):
            EmptyStateView(Text(M.importDone(count))).fillsPage()
        case .problem(let problem):
            EmptyStateView(Text(Self.message(problem))).fillsPage()
        }
    }

    static func message(_ problem: MemoryImportStore.Problem) -> String {
        switch problem {
        case .tooManyFiles(let maximum): M.importTooMany(maximum)
        case .tooLong(let name, let maximum): M.importTooLong(name, maximum)
        case .nothingFound: M.importEmpty
        case .unreadable: M.importUnreadable
        case .failed: M.actionFailed
        }
    }
}

struct ImportItemRow: View {
    let item: MemoryImportItem
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(alignment: .top, spacing: SL.rowGap) {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    Text(item.text).foregroundStyle(item.selectable ? Color.hmText : Color.hmMuted)
                    Text(item.from).font(.footnote).foregroundStyle(Color.hmMuted)
                    if let flag = item.flag.flatMap(M.importFlag) {
                        Text(flag).font(.footnote).foregroundStyle(Color.hmMuted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                RowIcon(.check)
                    .opacity(item.checked && item.selectable ? 1 : 0)
            }
            .contentShape(Rectangle())
        }
        .disabled(!item.selectable)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(item.checked && item.selectable ? .isSelected : [])
    }
}
