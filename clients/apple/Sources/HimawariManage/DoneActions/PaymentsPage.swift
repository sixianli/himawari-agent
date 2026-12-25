import HimawariCore
import HimawariDesign
import SwiftUI

struct PaymentsSection: View {
    let store: DoneActionsStore

    var body: some View {
        if !store.entries.isEmpty {
            Section {
                NavigationLink {
                    PaymentsPage(store: store)
                } label: {
                    SettingsRow(icon: nil, title: M.paymentsTitle, value: store.more ? nil : store.entries.count.formatted())
                }
                .accessibilityIdentifier("payments-made")
            } header: {
                Text(M.paymentsGroup).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(M.paymentsFootnote).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct PaymentsPage: View {
    let store: DoneActionsStore
    var now: () -> Date = Date.init

    var body: some View {
        SettingsPage(title: M.paymentsTitle) {
            SettingsGroup(label: nil) {
                ForEach(store.entries) { entry in
                    NavigationLink {
                        DoneActionPage(store: store, entryId: entry.entryId)
                    } label: {
                        SettingsRow(icon: nil, title: entry.title ?? M.doneActionDetail(entry.detail), detail: detail(entry))
                    }
                    .accessibilityIdentifier("payment-\(entry.entryId)")
                }
            }
            if store.more {
                Section {
                    Button(M.doneActionsLoadMore) { Task { await store.loadMore() } }
                        .frame(maxWidth: .infinity)
                }
            }
        }
        .refreshable { await store.load() }
    }

    private func detail(_ entry: DoneAction) -> String {
        [M.doneActionWhen(entry.createdAt, now: now()), M.paymentStatus(entry)].compactMap { $0 }.joined(separator: " · ")
    }
}
