#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacOwedPage: View {
    let store: OwedStore
    let messageOpener: DeveloperMessageOpener?
    let opening: HerOpening?
    var now: () -> Date = Date.init
    @State private var selection: String?

    var body: some View {
        ListAndDetail((store.ready + store.groups.flatMap(\.items) + store.past).map(\.itemId), selection: $selection) {
            section(M.owedReadyGroup, store.ready)
            ForEach(store.groups) { group in
                section(M.owedMissing(group.missing) + " · " + M.owedRequested(group.timesRequested), group.items)
            }
            section(M.owedPastTitle, store.past)
        } detail: { itemId in
            if let item = store.item(itemId) { detail(item) }
        } nothing: {
            nothing
        }
        .task { await store.load() }
        .onChange(of: opening, initial: true) { _, opening in
            if case .owed(let itemIds) = opening?.target, itemIds.count == 1 { selection = itemIds[0] }
        }
        .owedChangeAlert(store)
    }

    @ViewBuilder
    private func section(_ title: String, _ items: [OwedThing]) -> some View {
        if !items.isEmpty {
            Section {
                ForEach(items) { item in
                    ListedRow(item.itemId) {
                        ListedTitle(item.what, detail: item.isWaiting ? nil : [M.owedStatus(item.status), item.note].compactMap(\.self).joined(separator: " · "))
                    }
                    .contextMenu { buttons(item) }
                }
            } header: {
                ListedHeader(title)
            }
        }
    }

    @ViewBuilder
    private var nothing: some View {
        switch store.phase {
        case .loading: LoadingState()
        case .loaded: EmptyState(title: M.owedEmpty, systemImage: "list.bullet.rectangle.portrait")
        case .failed, .unsupported: LoadFailedState(title: M.owedLoadFailed) { await store.load() }
        }
    }

    private func detail(_ item: OwedThing) -> some View {
        DetailPane(item.what, note: M.owedStatus(item.status)) {
            DetailRows {
                DetailRow(item.status == .owed ? M.owedMissingLabel : M.owedWasMissingLabel, item.missing)
                DetailRow(M.owedProgressLabel, item.progress)
                if !item.isWaiting, let note = item.note {
                    DetailRow(M.owedNoteLabel, note)
                }
            }
            DetailButtons { buttons(item) }
            DetailSections { OwedWords(item: item, messageOpener: messageOpener, now: now) }
        }
    }

    @ViewBuilder
    private func buttons(_ item: OwedThing) -> some View {
        Group {
            if item.status == .asked, let option = item.question?.item {
                Button(option.label) { Task { await store.accept(item) } }
                    .accessibilityIdentifier("owed-accept")
            }
            if item.isWaiting {
                Button(M.owedDrop) { Task { await store.change(item, .drop) } }
                    .accessibilityIdentifier("owed-drop")
            } else if item.canPutBack {
                Button(M.owedPutBack) { Task { await store.change(item, .restore) } }
                    .accessibilityIdentifier("owed-put-back")
            }
        }
        .disabled(store.working.contains(item.itemId))
    }
}
#endif
