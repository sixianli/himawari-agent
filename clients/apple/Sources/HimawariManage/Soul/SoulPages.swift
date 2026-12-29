import HimawariCore
import HimawariDesign
import SwiftUI

struct SoulPages: View {
    let store: SoulStore
    let page: HerPage.Page
    let back: () -> Void

    var body: some View {
        switch page {
        case .soul: SoulPage(store: store)
        case .soulVersions: SoulVersionsPage(store: store)
        case .soulVersion(let version): SoulVersionPage(store: store, version: version, back: back)
        default: EmptyView()
        }
    }
}

struct SoulPage: View {
    let store: SoulStore
    @State private var editing = false

    var body: some View {
        GroupedPage(M.soulTitle) {
            if let soul = store.soul {
                if soul.proposal?.approvalId != nil {
                    Section {
                        NavigationLink(value: HerPage.Page.approvals) { HerLinkLabel(title: M.soulProposal) }
                            .accessibilityIdentifier("soul.proposal")
                    }
                }
                SoulTextSections(text: soul.text)
                Section {
                    NavigationLink(value: HerPage.Page.soulVersions) {
                        HerLinkLabel(title: M.soulVersions, value: M.fileVersion(soul.version))
                    }
                } footer: {
                    Text(M.soulLimits).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .overlay {
            if store.soul == nil {
                if store.phase == .failed {
                    LoadFailedState(title: M.soulLoadFailed) { await store.load() }
                } else {
                    ProgressView()
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(M.soulEdit) { editing = true }
                    .disabled(store.soul == nil)
            }
        }
        .sheet(isPresented: $editing) { SoulEditSheet(store: store) }
        .refreshable { await store.load() }
        .task { await store.load() }
    }
}

struct SoulTextSections: View {
    let text: String

    var body: some View {
        ForEach(Array(SoulPart.parts(of: text).enumerated()), id: \.offset) { _, part in
            Section {
                ForEach(Array(part.lines.enumerated()), id: \.offset) { _, line in
                    SoulLine(text: line)
                }
            } header: {
                if let heading = part.heading {
                    Text(heading).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }
}

struct SoulLine: View {
    let text: String

    var body: some View {
        Text(text)
            .foregroundStyle(Color.hmText)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }
}

struct SoulEditSheet: View {
    let store: SoulStore
    @State private var text: String
    @State private var problem: SoulStore.Outcome?
    @State private var leaving = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    init(store: SoulStore) {
        self.store = store
        _text = State(initialValue: store.draft ?? store.soul?.text ?? "")
    }

    private var saved: String { store.soul?.text ?? "" }
    private var draft: SoulDraft { SoulDraft(text: text, maximumCharacters: store.soul?.maximumCharacters ?? 0) }
    private var changed: Bool { draft.trimmed != saved }

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .focused($focused)
                .scrollContentBackground(.hidden)
                .padding(.horizontal)
                .accessibilityLabel(M.soulVersionText)
                .accessibilityIdentifier("soul.text")
                .safeAreaInset(edge: .bottom) { count }
                .pageBackground()
                .navigationTitle(M.soulEditTitle)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(M.cancel) {
                            if changed { leaving = true } else { leave() }
                        }
                        .confirmationDialog(M.soulLeave, isPresented: $leaving, titleVisibility: .visible) {
                            Button(M.soulLeaveDrop, role: .destructive) { leave() }
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(M.save) { Task { await save() } }
                            .disabled(!draft.canSave(over: saved) || store.working)
                    }
                }
        }
        #if os(macOS)
        .frame(minWidth: DesignTokens.Size.bubbleMaxWidth, minHeight: DesignTokens.Size.bubbleMaxWidth)
        #endif
        .onChange(of: text) { _, written in store.draft = written }
        .task { focused = true }
        .alert(problemTitle, isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
        } message: {
            if problem == .changedElsewhere { Text(M.soulChangedElsewhereDetail) }
        }
    }

    private var count: some View {
        Text(M.soulCount(draft))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(draft.over > 0 ? Color.hmDanger : Color.hmMuted)
            .monospacedDigit()
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding()
            .accessibilityIdentifier("soul.count")
    }

    private var problemTitle: String {
        problem == .changedElsewhere ? M.soulChangedElsewhere : M.soulSaveFailed
    }

    private func save() async {
        let outcome = await store.save(draft.trimmed)
        if outcome == .saved { dismiss() } else { problem = outcome }
    }

    private func leave() {
        store.draft = nil
        dismiss()
    }
}

struct SoulVersionsPage: View {
    let store: SoulStore
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(M.soulVersions) {
            Section {
                ForEach(store.soul?.versions ?? []) { version in
                    NavigationLink(value: HerPage.Page.soulVersion(version.version)) {
                        LabeledContent {
                            if version.current { Text(M.skillVersionCurrent).foregroundStyle(Color.hmMuted) }
                        } label: {
                            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                                Text(M.fileVersion(version.version))
                                    .hmType(SL.rowValue)
                                    .foregroundStyle(Color.hmText)
                                Text(M.soulVersionLine(version, now: now()))
                                    .hmType(DesignTokens.TypeScale.caption)
                                    .foregroundStyle(Color.hmMuted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
            }
        }
        .task { if store.soul == nil { await store.load() } }
    }
}

struct SoulVersionPage: View {
    let store: SoulStore
    let version: Int
    let back: () -> Void
    @State private var detail: SoulVersionDetail?
    @State private var failed = false
    @State private var returnFailed = false

    var body: some View {
        GroupedPage(M.fileVersion(version)) {
            if let detail {
                if !detail.changes.isEmpty {
                    Section {
                        ForEach(Array(detail.changes.enumerated()), id: \.offset) { _, change in
                            SoulChangeRow(change: change)
                        }
                    } header: {
                        header(M.soulVersionChanges)
                    }
                }
                if !detail.quotes.isEmpty {
                    Section {
                        ForEach(Array(detail.quotes.enumerated()), id: \.offset) { _, quote in
                            SoulLine(text: quote.text)
                        }
                    } header: {
                        header(M.soulVersionQuotes)
                    }
                }
                if store.soul?.version != version {
                    Section {
                        Button(M.soulVersionReturn) { Task { await restore() } }
                            .foregroundStyle(Color.hmText)
                            .disabled(store.working)
                    }
                }
                SoulTextSections(text: detail.text)
            }
        }
        .overlay {
            if detail == nil {
                if failed {
                    LoadFailedState(title: M.soulLoadFailed) { await load() }
                } else {
                    ProgressView()
                }
            }
        }
        .task { await load() }
        .alert(M.soulReturnFailed, isPresented: $returnFailed) {}
    }

    private func header(_ title: String) -> some View {
        Text(title).foregroundStyle(Color.hmMuted)
    }

    private func load() async {
        failed = false
        do {
            detail = try await store.version(version)
        } catch {
            failed = detail == nil
        }
    }

    private func restore() async {
        if await store.restore(version) == .saved { back() } else { returnFailed = true }
    }
}

struct SoulChangeRow: View {
    let change: SoulChange

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            if let before = change.before { part(M.diffBefore, before, Color.hmMuted) }
            if let after = change.after { part(M.diffAfter, after, Color.hmText) }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func part(_ title: String, _ text: String, _ color: Color) -> some View {
        Text(title)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
        Text(text)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }
}
