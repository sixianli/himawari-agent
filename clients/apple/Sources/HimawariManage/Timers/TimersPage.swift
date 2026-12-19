import HimawariCore
import HimawariDesign
import SwiftUI

struct TimersPage: View {
    let store: TimersStore
    let back: () -> Void
    var now: () -> Date = Date.init
    @State private var cancelling: OwnerTimer?

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: M.timersTitle, leading: .back, action: back)
            List {
                ForEach(store.groups) { group in
                    Section {
                        ForEach(group.timers) { timer in
                            row(timer)
                        }
                    } header: {
                        TimersNote(text: M.timerKind(group.kind))
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .timersListStyle()
            .refreshable { await store.load() }
            .overlay { emptyState }
        }
        .himawariScreenBackground()
        .task { await store.load() }
        .confirmationDialog(cancelling?.name ?? "", isPresented: Binding(get: { cancelling != nil }, set: { if !$0 { cancelling = nil } }), titleVisibility: .visible) {
            Button(M.timerCancel, role: .destructive) {
                if let timer = cancelling { change(timer, .cancel) }
            }
        } message: {
            Text(M.timerCancelWarning)
        }
        .alert(M.timerChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    @ViewBuilder
    private var emptyState: some View {
        if store.timers.isEmpty {
            switch store.phase {
            case .loading:
                EmptyView()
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
                    .hmType(SL.rowValue)
                    .foregroundStyle(Color.hmText)
                    .lineLimit(Self.titleLines)
                Text(TimerText.line(timer, now: now()))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .listRowBackground(Color.hmSurface)
        .listRowSeparatorTint(Color.hmSeparator)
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

struct TimersNote: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Color.hmMuted)
            .fixedSize(horizontal: false, vertical: true)
            .textCase(nil)
    }
}

enum TimerText {
    static func when(_ date: Date, now: Date) -> String { M.dayAndTime(date, now: now) }

    static func line(_ timer: OwnerTimer, now: Date) -> String {
        if timer.kind == .condition {
            var parts = [M.conditionCheck(timer.checkEveryMinutes), M.timerBy(timer.createdBy)]
            if timer.runCount > 0 { parts.append(M.conditionMet(timer.runCount)) }
            return parts.joined(separator: " · ")
        }
        var parts: [String] = []
        if timer.status == .paused {
            parts.append(M.timerPaused)
        } else if let next = timer.nextAt {
            parts.append(when(next, now: now))
        }
        if timer.kind == .recurring { parts.append(timer.schedule) }
        parts.append(M.timerBy(timer.createdBy))
        if timer.runCount > 0 { parts.append(M.timerRan(timer.runCount, timer.spentMicros)) }
        return parts.joined(separator: " · ")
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

extension View {
    @ViewBuilder
    func timersListStyle(iconRows: Bool = true) -> some View {
        #if os(iOS)
        listStyle(.insetGrouped)
            .environment(\.defaultMinListRowHeight, iconRows ? ManageLayout.SettingsSheet.rowMinHeight : ManageLayout.SettingsSheet.readoutRowMinHeight)
        #else
        listStyle(.inset)
        #endif
    }
}
