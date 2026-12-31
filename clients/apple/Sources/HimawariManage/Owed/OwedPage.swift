import HimawariCore
import HimawariDesign
import SwiftUI

struct OwedSections: View {
    let store: OwedStore

    var body: some View {
        if !store.unanswerable.isEmpty {
            SettingsGroup(label: M.owedReadyGroup) {
                ForEach(store.unanswerable) { OwedRow(store: store, item: $0) }
            }
        }
        ForEach(store.waits) { wait in
            SettingsGroup(label: wait.id == store.waits.first?.id ? M.owedWaitGroup : nil) {
                ToolWaitRow(wait: wait)
                Button { Task { await store.stopWaiting(wait) } } label: {
                    Text(M.owedDrop).foregroundStyle(Color.hmText)
                }
                .disabled(store.working.contains(wait.itemId))
                .accessibilityIdentifier("wait-drop-\(wait.itemId)")
            }
        }
        if !store.groups.isEmpty { Section { BlockHeading(M.owedNeedsAbility) } }
        ForEach(store.groups) { group in
            Section {
                ForEach(group.items) { OwedRow(store: store, item: $0) }
            } header: {
                OwedGroupHeader(group: group)
            }
        }
    }
}

struct OwedPastPage: View {
    let store: OwedStore

    var body: some View {
        GroupedPage(M.owedPastTitle) {
            if store.past.isEmpty {
                switch store.phase {
                case .loading: LoadingState().fillsPage()
                case .failed: LoadFailedState(title: M.tasksUnread) { await store.load() }.fillsPage()
                case .loaded, .unsupported: EmptyState(title: M.owedPastEmpty, systemImage: "list.bullet.rectangle.portrait").fillsPage()
                }
            } else {
                Section {
                    ForEach(store.past) { OwedRow(store: store, item: $0, showsStatus: true) }
                }
            }
        }
        .refreshable { await store.load() }
        .owedChangeAlert(store)
    }
}

struct ToolWaitRow: View {
    let wait: ToolWait
    var now: () -> Date = Date.init

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(wait.what)
                .foregroundStyle(Color.hmText)
            Text(M.owedWaitUntil(wait.tool, M.dayAndTime(wait.until, now: now())))
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("wait-\(wait.itemId)")
    }
}

struct OwedGroupHeader: View {
    let group: OwedGroup

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack {
                missing
                Spacer()
                times
            }
            VStack(alignment: .leading) {
                missing.fixedSize(horizontal: false, vertical: true)
                times
            }
        }
        .foregroundStyle(Color.hmMuted)
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var missing: some View { Text(M.owedMissing(group.missing)) }
    private var times: some View { Text(M.owedRequested(group.timesRequested)) }
}

struct OwedRow: View {
    let store: OwedStore
    let item: OwedThing
    var showsStatus = false

    var body: some View {
        NavigationLink(value: HerPage.Page.owedThing(item.itemId)) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(item.what)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                if showsStatus {
                    Text([M.owedStatus(item.status), item.note].compactMap(\.self).joined(separator: " · "))
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) { change }
        .contextMenu { change }
        .accessibilityIdentifier("owed-\(item.itemId)")
    }

    @ViewBuilder
    private var change: some View {
        if item.isWaiting {
            Button(M.owedDrop) { Task { await store.change(item, .drop) } }
                .disabled(store.working.contains(item.itemId))
        } else if item.canPutBack {
            Button(M.owedPutBack) { Task { await store.change(item, .restore) } }
                .disabled(store.working.contains(item.itemId))
        }
    }
}

extension View {
    func owedChangeAlert(_ store: OwedStore) -> some View {
        alert(M.owedChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }
}
