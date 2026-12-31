import HimawariCore
import HimawariDesign
import SwiftUI

struct ChatDaysPage: View {
    @State private var store: ChatDaysStore
    @State private var asking: ChatDayPick?
    private let deleted: () -> Void

    init(client: ChatDeletionClient, deleted: @escaping () -> Void) {
        _store = State(initialValue: ChatDaysStore(client: client))
        self.deleted = deleted
    }

    var body: some View {
        GroupedPage(M.deleteChatsTitle) {
            switch store.phase {
            case .loading:
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .outsideRowCard()
            case .unreachable:
                LoadFailedState(title: M.chatDaysUnreachable) { await store.load() }
                    .outsideRowCard()
            case .loaded:
                if store.days.isEmpty {
                    UnavailableState(M.noChatsLeft, systemImage: IconName.trash.symbol)
                        .outsideRowCard()
                } else {
                    ForEach(store.months) { month in
                        Section {
                            ForEach(month.days) { day in
                                ChatDayRow(day: day, picked: store.picked.contains(day.date)) { store.toggle(day) }
                            }
                        } header: {
                            Text(Self.title(of: month)).foregroundStyle(Color.hmMuted)
                        }
                    }
                }
            }
        }
        .toolbar {
            if !store.days.isEmpty {
                ToolbarItem(placement: .primaryAction) {
                    Button(store.allPicked ? M.chooseNoDays : M.chooseAllDays) { store.toggleAll() }
                        .accessibilityIdentifier("chat.days.all")
                }
            }
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            if !store.days.isEmpty { deleteButton.pinnedBar("chat.days") }
        }
        .task { await store.load() }
        .sheet(item: $asking) { pick in
            ChatDeletionSheet(store: ChatDeletionStore(pick: .days(pick), client: store.client), chooseMore: nil, close: { asking = nil }) { _ in
                asking = nil
                deleted()
            }
        }
    }

    private var deleteButton: some View {
        Button(role: .destructive) {
            asking = store.pick
        } label: {
            Text(M.deleteDayCount(store.picked.count))
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmDanger)
                .opacity(store.picked.isEmpty ? DesignTokens.Options.staleOpacity : 1)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .disabled(store.picked.isEmpty)
        .scenePadding(.horizontal)
        .padding(.vertical, SL.rowGap)
        .accessibilityIdentifier("chat.days.delete")
    }

    private static func title(of month: ChatDaysStore.Month) -> String {
        guard let date = ChatDaysStore.date(month.id) else { return month.id }
        let thisYear = Calendar.current.isDate(date, equalTo: Date(), toGranularity: .year)
        return date.formatted(thisYear ? .dateTime.month(.abbreviated) : .dateTime.year().month(.abbreviated))
    }
}

private struct ChatDayRow: View {
    let day: ChatDays.Day
    let picked: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: SL.rowGap) {
                PickCircle(picked: picked)
                Text(ChatDaysStore.date(day.date).map { SystemDate.day($0) } ?? day.date)
                    .foregroundStyle(Color.hmText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(M.trashedRounds(day.rounds)).foregroundStyle(Color.hmMuted)
            }
            .contentShape(Rectangle())
        }
        .rowButton()
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityIdentifier("chat.days.day")
    }
}
