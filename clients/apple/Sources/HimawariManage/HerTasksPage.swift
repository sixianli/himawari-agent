import HimawariCore
import HimawariDesign
import SwiftUI

public struct HerWork {
    let jobs: @MainActor () -> Int
    let finishedToday: @MainActor () -> Int
    let underWay: @MainActor (_ openApprovals: @escaping () -> Void) -> AnyView
    let finished: @MainActor () -> AnyView
    let rounds: @MainActor () -> AnyView
    let refresh: @MainActor () async -> Void

    public init(
        jobs: @escaping @MainActor () -> Int,
        finishedToday: @escaping @MainActor () -> Int,
        underWay: @escaping @MainActor (_ openApprovals: @escaping () -> Void) -> AnyView,
        finished: @escaping @MainActor () -> AnyView,
        rounds: @escaping @MainActor () -> AnyView,
        refresh: @escaping @MainActor () async -> Void
    ) {
        self.jobs = jobs
        self.finishedToday = finishedToday
        self.underWay = underWay
        self.finished = finished
        self.rounds = rounds
        self.refresh = refresh
    }
}

struct HerTasksPage: View {
    let workspace: HerWorkspace
    let doors: HerDoors
    let openApprovals: () -> Void
    @Environment(\.calendar) private var calendar

    var body: some View {
        let now = Date()
        let timers = workspace.timers
        let work = doors.work
        let waiting = doors.actions?.waitingCount ?? 0
        let underWay = work?.jobs() ?? 0
        let finished = work?.finishedToday() ?? 0
        let upcoming = TimerList.upcoming(timers.timers, after: now, calendar: calendar)
        GroupedPage(M.tasksTitle) {
            if waiting > 0 {
                Section {
                    NavigationLink(value: HerPage.Page.approvals) {
                        HerLinkLabel(title: M.approvalsWaiting, icon: .hourglass, value: M.approvalsCount(waiting))
                    }
                }
            }
            if waiting + underWay + finished == 0, upcoming.isEmpty, timers.phase != .loading {
                ContentUnavailableView(M.nothingNow, systemImage: "checkmark")
                    .listRowBackground(Color.clear)
            }
            work?.underWay(openApprovals)
            if !upcoming.isEmpty {
                Section {
                    ForEach(upcoming) { timer in
                        NavigationLink(value: HerPage.Page.timer(timer.timerId)) {
                            HerLinkLabel(title: timer.name, value: timer.nextAt.map { TimerText.when($0, now: now) })
                        }
                    }
                    allTimers
                } header: {
                    Text(M.comingUp).foregroundStyle(Color.hmMuted)
                }
            }
            if finished > 0 { work?.finished() }
            Section {
                if upcoming.isEmpty { allTimers }
                allTasks
                if shown.contains(.doneActions) {
                    NavigationLink(value: HerPage.Page.doneActions) {
                        VStack(alignment: .leading, spacing: SL.rowTextGap) {
                            Text(HerEntry.doneActions.title)
                                .foregroundStyle(Color.hmText)
                            Text(M.doneActionsNote)
                                .font(.subheadline)
                                .foregroundStyle(Color.hmMuted)
                        }
                    }
                }
                if shown.contains(.owed) {
                    NavigationLink(value: HerPage.Page.owed) {
                        HerLinkLabel(title: HerEntry.owed.title, value: workspace.owedReadyWords)
                    }
                }
            }
        }
    }

    private var shown: [HerEntry] {
        HerEntry.entries(on: HerEntryGroup.onTasksPage).filter { workspace.isAvailable($0, doors: doors) }
    }

    @ViewBuilder
    private var allTimers: some View {
        if shown.contains(.timers) {
            NavigationLink(value: HerPage.Page.timers) { HerLinkLabel(title: M.allTimersTitle) }
        }
    }

    @ViewBuilder
    private var allTasks: some View {
        if shown.contains(.tasks) {
            NavigationLink(value: HerPage.Page.tasks) { HerLinkLabel(title: HerEntry.tasks.title) }
        }
    }
}
