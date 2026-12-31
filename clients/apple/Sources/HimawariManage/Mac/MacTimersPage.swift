#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacTimersPage: View {
    let store: TimersStore
    var now: () -> Date = Date.init
    @State private var selection: String?
    @State private var cancelling: OwnerTimer?

    var body: some View {
        ListAndDetail(store.groups.flatMap(\.timers).map(\.timerId), selection: $selection) {
            ForEach(store.groups) { group in
                Section {
                    ForEach(group.timers) { timer in
                        ListedRow(timer.timerId) {
                            ListedTitle(timer.name, detail: TimerText.line(timer, now: now()))
                        }
                        .contextMenu { buttons(timer) }
                    }
                } header: {
                    ListedHeader(M.timerStage(group.stage))
                }
            }
        } detail: { id in
            if let timer = store.timer(id) { detail(timer) }
        } nothing: {
            nothing
        }
        .task { await store.load() }
        .confirmationDialog(cancelling?.name ?? "", isPresented: Binding(get: { cancelling != nil }, set: { if !$0 { cancelling = nil } }), titleVisibility: .visible) {
            Button(M.timerCancel, role: .destructive) {
                if let timer = cancelling { change(timer, .cancel) }
            }
        } message: {
            Text(cancelling?.kind == .condition ? M.conditionCancelWarning : M.timerCancelWarning)
        }
        .alert(M.timerChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    @ViewBuilder
    private var nothing: some View {
        switch store.phase {
        case .loading: LoadingState()
        case .loaded: EmptyState(title: M.timersEmpty, systemImage: "alarm", detail: M.timersEmptyDetail)
        case .failed, .unsupported: LoadFailedState(title: M.timersLoadFailed) { await store.load() }
        }
    }

    private func detail(_ timer: OwnerTimer) -> some View {
        DetailPane(timer.name, note: timer.kind == .condition ? TimerText.checkDetail(timer, now: now()) : TimerText.whenDetail(timer, now: now())) {
            Text(timer.task)
                .hmType(DesignTokens.TypeScale.bubble)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
            DetailRows {
                if let condition = timer.condition {
                    DetailRow(M.conditionLabel, condition)
                }
                DetailRow(M.timerByLabel, ([M.timerByOn(timer.createdBy, timer.createdAt)] + timer.ownerWordLines.map(M.quoted)).joined(separator: "\n"))
                if let result = timer.lastResult {
                    DetailRow(M.timerLastLabel, TimerText.when(result.at, now: now()) + " · " + result.text)
                } else if timer.kind != .condition, let last = timer.lastAt {
                    DetailRow(M.timerLastLabel, TimerText.when(last, now: now()))
                }
                if timer.kind == .condition {
                    DetailRow(M.conditionMetLabel, M.conditionMet(timer.runCount))
                } else if timer.runCount > 0 {
                    DetailRow(M.timerRanLabel, M.timerRanDetail(timer.runCount, timer.spentMicros))
                }
                if let budget = timer.runBudgetMicros {
                    DetailRow(M.timerBudgetLabel, M.money(budget))
                }
            }
            DetailButtons { buttons(timer) }
        }
    }

    @ViewBuilder
    private func buttons(_ timer: OwnerTimer) -> some View {
        let busy = store.working.contains(timer.timerId)
        if timer.canPause {
            Button(timer.status == .paused ? M.timerResume : M.timerPause) {
                change(timer, timer.status == .paused ? .resume : .pause)
            }
            .disabled(busy)
        }
        Button(role: .destructive) { cancelling = timer } label: {
            Text(M.timerCancel).foregroundStyle(Color.hmDanger)
        }
        .disabled(busy)
    }

    private func change(_ timer: OwnerTimer, _ action: OwnerTimer.Action) {
        Task { await store.change(timer, action, reason: M.timerReason(action, timer.name)) }
    }
}
#endif
