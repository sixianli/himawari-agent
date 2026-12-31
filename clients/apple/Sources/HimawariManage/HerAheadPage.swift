import HimawariCore
import HimawariDesign
import SwiftUI

struct HerAheadPage: View {
    let workspace: HerWorkspace
    var now: () -> Date = Date.init
    @State private var cancelling: OwnerTimer?

    var body: some View {
        GroupedPage(M.comingUp) {
            ForEach(workspace.timers.groups) { group in
                Section {
                    BlockHeading(group.stage == .next ? M.timersTimed : M.timerStage(group.stage))
                    switch group.stage {
                    case .next:
                        TimerDaySections(store: workspace.timers, timers: group.timers, now: now(), cancelling: $cancelling)
                    case .waiting, .paused:
                        ForEach(group.timers) { row($0) }
                    }
                }
            }
            OwedSections(store: workspace.owed)
            if readFailed {
                LoadFailedState(title: M.tasksUnread) { await load() }.fillsPage()
            } else if isEmpty {
                if isReading {
                    LoadingState().fillsPage()
                } else {
                    EmptyState(title: M.aheadEmpty, systemImage: "alarm", detail: M.timersEmptyDetail).fillsPage()
                }
            }
        }
        .closeRows()
        .refreshable { await load() }
        .task { await load() }
        .confirmsTimerCancel($cancelling, in: workspace.timers)
        .owedChangeAlert(workspace.owed)
    }

    private func row(_ timer: OwnerTimer) -> some View {
        NavigationLink(value: HerPage.Page.timer(timer.timerId)) {
            TimerWords(timer: timer, line: TimerText.line(timer, now: now()))
                .frame(minHeight: DesignTokens.Size.minTapTarget)
                .contentShape(Rectangle())
        }
        .wholeRowLink()
        .withoutCard()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("timer-slot-\(timer.timerId)")
        .changesTimer(timer, in: workspace.timers, cancelling: $cancelling)
    }

    private var isEmpty: Bool {
        let owed = workspace.owed
        return workspace.timers.groups.isEmpty && owed.unanswerable.isEmpty && owed.waits.isEmpty && owed.groups.isEmpty
    }

    private var isReading: Bool { workspace.timers.phase == .loading || workspace.owed.phase == .loading }
    private var readFailed: Bool { workspace.timers.phase == .failed || workspace.owed.phase == .failed }

    private func load() async {
        async let timers: Void = workspace.timers.load()
        async let owed: Void = workspace.owed.load()
        _ = await (timers, owed)
    }
}
