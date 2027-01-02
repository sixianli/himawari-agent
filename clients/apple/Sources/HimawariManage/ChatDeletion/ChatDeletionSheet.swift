import HimawariCore
import HimawariDesign
import SwiftUI

public struct ChatDeletionSheet: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var store: ChatDeletionStore
    private let chooseMore: (() -> Void)?
    private let close: () -> Void
    private let deleted: (Int) -> Void

    public init(client: ChatDeletionClient, pick: ChatDeletionPick, chooseMore: (() -> Void)?, close: @escaping () -> Void, deleted: @escaping (DeletedRounds) -> Void) {
        self.init(store: ChatDeletionStore(pick: pick, client: client), chooseMore: chooseMore, close: close) {
            deleted(DeletedRounds(pick: pick, rounds: $0))
        }
    }

    init(store: ChatDeletionStore, chooseMore: (() -> Void)?, close: @escaping () -> Void, deleted: @escaping (Int) -> Void) {
        _store = State(initialValue: store)
        self.chooseMore = chooseMore
        self.close = close
        self.deleted = deleted
    }

    private var title: String {
        switch store.pick {
        case .rounds: M.deleteRounds(store.rounds)
        case .days(let pick): M.deleteDays(pick.dates)
        case .offered(let pick): pick.wholeDays.map(M.deleteDays) ?? M.deleteRounds(store.rounds)
        }
    }

    public var body: some View {
        NavigationStack {
            GroupedPage(title) { content }
                .safeAreaBar(edge: .bottom, spacing: 0) { bottomBar.pinnedBar("chat.deletion") }
        }
        .task { await store.load() }
        .task { await store.findMentions() }
        .alert(M.deletionFailed, isPresented: shows(.failed)) {}
        .alert(M.deletionStillRunning, isPresented: shows(.stillRunning)) {}
        .alert(M.deletionNotCounted, isPresented: shows(.notCounted)) {}
        .interactiveDismissDisabled(store.deleting)
        .sheetHeights([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var content: some View {
        switch store.phase {
        case .loading:
            ProgressView()
                .frame(maxWidth: .infinity)
                .outsideRowCard()
        case .unreachable:
            LoadFailedState(title: M.deletionUnreachable) { await store.load() }
                .outsideRowCard()
        case .gone:
            UnavailableState(M.deletionGone, systemImage: IconName.trash.symbol)
                .outsideRowCard()
        case .ready(let preview):
            if typeSize.isAccessibilitySize {
                Section { whatStays(preview).outsideRowCard() }
            }
            if !preview.memories.isEmpty || !preview.files.isEmpty {
                Section {
                    if !preview.memories.isEmpty {
                        ChatDeletionChoice(title: M.forgetToo(preview.memories.count), isOn: $store.forgetsMemories, lines: preview.memories.map(\.text))
                    }
                    if !preview.files.isEmpty {
                        ChatDeletionChoice(title: M.deleteFilesToo(preview.files.count), isOn: $store.deletesFiles, lines: preview.files.map(\.name))
                    }
                }
            }
            mentions
        }
    }

    @ViewBuilder private var mentions: some View {
        switch store.mentions {
        case .looking:
            Section {
                HStack(spacing: SL.rowGap) {
                    ProgressView()
                    Text(M.lookingForMentions).foregroundStyle(Color.hmMuted)
                }
                .accessibilityElement(children: .combine)
            }
        case .unreachable:
            Section {
                Button {
                    Task { await store.findMentions() }
                } label: {
                    VStack(alignment: .leading, spacing: SL.rowTextGap) {
                        Text(M.lookAgain).foregroundStyle(Color.hmText)
                        Text(M.mentionsUnreachable)
                            .hmType(DesignTokens.TypeScale.caption)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
                .rowButton()
            }
        case .found(let found):
            if found.count == 1, let only = found.first {
                Section { row(only, title: M.mentionedLater(1)) }
            } else if !found.isEmpty {
                Section {
                    ForEach(found) { row($0, title: nil) }
                } header: {
                    Text(M.mentionedLater(found.count)).foregroundStyle(Color.hmMuted)
                }
            }
        }
    }

    private func row(_ mention: ChatMention, title: String?) -> some View {
        ChatMentionRow(mention: mention, title: title, picked: store.picked.contains(mention.id)) {
            Task { await store.toggle(mention) }
        }
        .disabled(store.counting || store.deleting)
    }

    private func footer(_ preview: ChatDeletionPreview) -> String {
        [preview.running ? M.deletionStopsFirst : nil, M.deletionKeeps(preview.kept), M.deletionRestorable(preview.trashDays)]
            .compactMap { $0 }
            .joined(separator: M.sentenceGap)
    }

    private var ready: Bool {
        if case .ready = store.phase { return true }
        return false
    }

    private var bottomBar: some View {
        VStack(spacing: SL.rowGap) {
            if case .ready(let preview) = store.phase, !typeSize.isAccessibilitySize {
                whatStays(preview)
            }
            buttons
        }
        .scenePadding(.horizontal)
        .padding(.vertical, SL.rowGap)
    }

    private func whatStays(_ preview: ChatDeletionPreview) -> some View {
        Text(footer(preview))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, SL.groupLabelPadding)
            .accessibilityIdentifier("chat.deletion.footer")
    }

    private var buttons: some View {
        ButtonPair {
            Button(role: .destructive) {
                Task {
                    if let gone = await store.delete(reason: title) { deleted(gone) }
                }
            } label: {
                if store.deleting {
                    ProgressView()
                } else {
                    Text(M.deletionConfirm).fontWeight(.semibold).foregroundStyle(Color.hmDangerOnGlass)
                }
            }
            .disabled(!ready || store.deleting || store.counting)
            .accessibilityLabel(Text(M.deletionConfirm))
            .accessibilityIdentifier("chat.deletion.confirm")
        } other: {
            Button {
                close()
                chooseMore?()
            } label: {
                Text(chooseMore == nil ? M.deletionCancel : M.deletionChooseMore).foregroundStyle(Color.hmText)
            }
            .disabled(store.deleting)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
    }

    private func shows(_ problem: ChatDeletionStore.Problem) -> Binding<Bool> {
        Binding(get: { store.problem == problem }, set: { if !$0 { store.problem = nil } })
    }
}

private struct ChatDeletionChoice: View {
    let title: String
    @Binding var isOn: Bool
    let lines: [String]
    @State private var expanded = false

    var body: some View {
        HStack(alignment: .top, spacing: SL.rowGap) {
            Button {
                expanded.toggle()
            } label: {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    HStack(spacing: SL.rowTextGap) {
                        Text(title).foregroundStyle(Color.hmText)
                        Icon(.chevronDown, size: DesignTokens.IconSize.chevron)
                            .foregroundStyle(Color.hmMuted)
                            .rotationEffect(expanded ? .degrees(180) : .zero)
                            .accessibilityHidden(true)
                    }
                    .frame(minHeight: DesignTokens.Size.minTapTarget)
                    if expanded {
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            Text(line)
                                .hmType(DesignTokens.TypeScale.caption)
                                .foregroundStyle(Color.hmMuted)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityValue(Text(expanded ? M.developerExpanded : M.developerCollapsed))
            .accessibilityIdentifier("chat.deletion.lines")
            Toggle(title, isOn: $isOn)
                .labelsHidden()
                .frame(minHeight: DesignTokens.Size.minTapTarget)
        }
        .listRowInsets(.vertical, SL.rowTextGap)
    }
}

private struct ChatMentionRow: View {
    let mention: ChatMention
    let title: String?
    let picked: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: SL.rowGap) {
                PickCircle(picked: picked)
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    Text(title ?? mention.quote).foregroundStyle(Color.hmText)
                    Text(detail)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .rowButton()
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityIdentifier("chat.deletion.mention")
    }

    private var detail: String {
        let day = Timestamp.parse(mention.saidAt).map { SystemDate.day($0, now: Date()) }
        return [title == nil ? nil : mention.quote, day].compactMap { $0 }.joined(separator: " · ")
    }
}
