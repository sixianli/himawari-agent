import HimawariCore
import HimawariDesign
import SwiftUI

struct TimersPage: View {
    let store: TimersStore
    var now: () -> Date = Date.init
    @State private var cancelling: OwnerTimer?

    var body: some View {
        GroupedPage(M.timersTitle) {
            ForEach(store.groups) { group in
                Section {
                    ForEach(group.timers) { timer in
                        row(timer)
                    }
                } header: {
                    Text(M.timerStage(group.stage)).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .refreshable { await store.load() }
        .overlay { emptyState }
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
    private var emptyState: some View {
        if store.timers.isEmpty {
            switch store.phase {
            case .loading:
                LoadingState()
            case .failed, .unsupported:
                LoadFailedState(title: M.timersLoadFailed) { await store.load() }
            case .loaded:
                EmptyState(title: M.timersEmpty, systemImage: "alarm", detail: M.timersEmptyDetail)
            }
        }
    }

    static let titleLines = 3

    private func row(_ timer: OwnerTimer) -> some View {
        NavigationLink(value: HerPage.Page.timer(timer.timerId)) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(timer.name)
                    .foregroundStyle(Color.hmText)
                    .lineLimit(Self.titleLines)
                Text(TimerText.line(timer, now: now()))
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) { cancelling = timer } label: { Text(M.timerCancel) }
            if timer.canPause {
                pauseButton(timer)
                    .tint(Color.hmMuted)
            }
        }
        .contextMenu {
            if timer.canPause {
                pauseButton(timer)
            }
            Button(role: .destructive) { cancelling = timer } label: { Text(M.timerCancel) }
        }
    }

    private func pauseButton(_ timer: OwnerTimer) -> some View {
        Button(timer.status == .paused ? M.timerResume : M.timerPause) {
            change(timer, timer.status == .paused ? .resume : .pause)
        }
        .disabled(store.working.contains(timer.timerId))
    }

    private func change(_ timer: OwnerTimer, _ action: OwnerTimer.Action) {
        Task { await store.change(timer, action, reason: M.timerReason(action, timer.name)) }
    }
}

enum TimerText {
    static func when(_ date: Date, now: Date) -> String { M.dayAndTime(date, now: now) }

    static func line(_ timer: OwnerTimer, now: Date) -> String {
        if timer.kind == .condition { return M.conditionCheck(timer.checkEveryMinutes) }
        let next = timer.status == .paused ? nil : timer.nextAt.map { when($0, now: now) }
        let repeats = timer.kind == .recurring || next == nil ? timer.schedule : nil
        return [next, repeats].compactMap { $0 }.joined(separator: " · ")
    }

    static func checkDetail(_ timer: OwnerTimer, now: Date) -> String {
        var parts = [M.conditionCheck(timer.checkEveryMinutes)]
        if let last = timer.lastAt { parts.append(M.conditionChecked(when(last, now: now))) }
        return parts.joined(separator: " · ")
    }

    static func whenDetail(_ timer: OwnerTimer, now: Date) -> String {
        if timer.status == .paused { return timer.schedule + " · " + M.timerPaused }
        guard let next = timer.nextAt else { return timer.schedule }
        return timer.schedule + " · " + M.timerNext(when(next, now: now))
    }
}
