#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacSoulPage: View {
    let store: SoulStore
    let openApprovals: (() -> Void)?
    var now: () -> Date = Date.init
    @State private var selection: Int?
    @State private var editing = false

    private var versions: [SoulVersion] { store.soul?.versions ?? [] }

    var body: some View {
        ListAndDetail(versions.map(\.version), selection: $selection) {
            ForEach(versions) { version in
                ListedRow(version.version) {
                    ListedTitle(name(version), detail: M.soulVersionLine(version, now: now()))
                }
            }
        } detail: { number in
            if let version = versions.first(where: { $0.version == number }) {
                DetailPane(name(version), note: M.soulVersionLine(version, now: now())) {
                    if version.current { current }
                    MacSoulVersion(store: store, version: version) { selection = nil }
                        .id(version.version)
                }
            }
        } nothing: {
            nothing
        }
        .onAppear { if store.draft != nil { editing = true } }
        .task { await store.load() }
    }

    private func name(_ version: SoulVersion) -> String {
        version.current ? "\(M.fileVersion(version.version)) · \(M.skillVersionCurrent)" : M.fileVersion(version.version)
    }

    @ViewBuilder
    private var current: some View {
        if let soul = store.soul {
            if editing {
                MacSoulEditor(store: store) { editing = false }
            } else {
                DetailSections { SoulTextSections(text: soul.text) }
                DetailButtons {
                    Button(M.soulEdit) { editing = true }
                        .accessibilityIdentifier("soul.edit")
                    if soul.proposal?.approvalId != nil, let openApprovals {
                        Button(M.soulProposal, action: openApprovals)
                            .accessibilityIdentifier("soul.proposal")
                    }
                }
            }
            Text(M.soulLimits)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmMuted)
        }
    }

    @ViewBuilder
    private var nothing: some View {
        if store.phase == .loading {
            LoadingState()
        } else {
            LoadFailedState(title: M.soulLoadFailed) { await store.load() }
        }
    }
}

private struct MacSoulEditor: View {
    let store: SoulStore
    let done: () -> Void
    @State private var text: String
    @State private var problem: SoulStore.Outcome?
    @FocusState private var focused: Bool

    init(store: SoulStore, done: @escaping () -> Void) {
        self.store = store
        self.done = done
        _text = State(initialValue: store.draft ?? store.soul?.text ?? "")
    }

    private var saved: String { store.soul?.text ?? "" }
    private var draft: SoulDraft { SoulDraft(text: text, maximumCharacters: store.soul?.maximumCharacters ?? 0) }

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
            TextEditor(text: $text)
                .hmType(DesignTokens.TypeScale.bubble)
                .focused($focused)
                .scrollContentBackground(.hidden)
                .padding(DesignTokens.Mac.listRowPaddingY)
                .frame(height: DesignTokens.Mac.editorHeight)
                .background(Color.hmSurface, in: .rect(cornerRadius: DesignTokens.Mac.detailPreviewRadius, style: .continuous))
                .accessibilityLabel(M.soulVersionText)
                .accessibilityIdentifier("soul.text")
            Text(M.soulCount(draft))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(draft.over > 0 ? Color.hmDanger : Color.hmMuted)
                .monospacedDigit()
                .accessibilityIdentifier("soul.count")
            DetailButtons {
                Button(M.save) { Task { await save() } }
                    .prominentButton(.bordered)
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!draft.canSave(over: saved) || store.working)
                Button(M.cancel) {
                    store.draft = nil
                    done()
                }
                .keyboardShortcut(.cancelAction)
                .disabled(store.working)
            }
        }
        .onChange(of: text) { _, written in store.draft = written }
        .onAppear { focused = true }
        .alert(problem == .changedElsewhere ? M.soulChangedElsewhere : M.soulSaveFailed, isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
        } message: {
            if problem == .changedElsewhere { Text(M.soulChangedElsewhereDetail) }
        }
    }

    private func save() async {
        let outcome = await store.save(draft.trimmed)
        if outcome == .saved { done() } else { problem = outcome }
    }
}

private struct MacSoulVersion: View {
    let store: SoulStore
    let version: SoulVersion
    let restored: () -> Void
    @State private var detail: SoulVersionDetail?
    @State private var failed = false
    @State private var returnFailed = false

    var body: some View {
        Group {
            if let detail {
                DetailSections {
                    if !version.current { SoulTextSections(text: detail.text) }
                    SoulVersionReasons(detail: detail)
                }
                if !version.current {
                    DetailButtons {
                        Button(M.soulVersionReturn) { Task { await restore() } }
                            .disabled(store.working)
                            .accessibilityIdentifier("soul.return")
                    }
                }
            } else if failed {
                LoadFailedState(title: M.soulLoadFailed) { await load() }
            } else {
                LoadingState()
            }
        }
        .task { await load() }
        .alert(M.soulReturnFailed, isPresented: $returnFailed) {}
    }

    private func load() async {
        failed = false
        do {
            detail = try await store.version(version.version)
        } catch {
            failed = detail == nil
        }
    }

    private func restore() async {
        if await store.restore(version.version) == .saved { restored() } else { returnFailed = true }
    }
}
#endif
