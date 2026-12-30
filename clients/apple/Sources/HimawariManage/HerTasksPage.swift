import HimawariCore
import HimawariDesign
import SwiftUI

public struct HerWork {
    public struct Finished: Identifiable, Sendable {
        public let id: String
        let title: String
        let result: String?
        let at: Date
        let runIds: Set<String>

        public init(id: String, title: String, result: String?, at: Date, runIds: Set<String>) {
            self.id = id
            self.title = title
            self.result = result
            self.at = at
            self.runIds = runIds
        }
    }

    let jobs: @MainActor () -> Int
    let underWay: @MainActor (_ openApprovals: @escaping () -> Void) -> AnyView
    let finishedToday: @MainActor () -> [Finished]
    let finished: @MainActor (_ id: String) -> AnyView
    let rounds: @MainActor () -> AnyView
    let roundRuns: @MainActor () -> [String]
    let loadRounds: @MainActor ([String]) async -> Void
    let refresh: @MainActor () async -> Void

    public init(
        jobs: @escaping @MainActor () -> Int,
        underWay: @escaping @MainActor (_ openApprovals: @escaping () -> Void) -> AnyView,
        finishedToday: @escaping @MainActor () -> [Finished],
        finished: @escaping @MainActor (_ id: String) -> AnyView,
        rounds: @escaping @MainActor () -> AnyView,
        roundRuns: @escaping @MainActor () -> [String],
        loadRounds: @escaping @MainActor ([String]) async -> Void,
        refresh: @escaping @MainActor () async -> Void
    ) {
        self.jobs = jobs
        self.underWay = underWay
        self.finishedToday = finishedToday
        self.finished = finished
        self.rounds = rounds
        self.roundRuns = roundRuns
        self.loadRounds = loadRounds
        self.refresh = refresh
    }
}

struct HerTasksPage: View {
    let workspace: HerWorkspace
    let doors: HerDoors
    let openApprovals: () -> Void
    @State private var opened: PendingApproval?
    @State private var passwordAsk: PasswordAsk?
    @State private var cancelling: OwnerTimer?
    @Environment(\.calendar) private var calendar

    var body: some View {
        let now = Date()
        let shown = TasksShown(workspace: workspace, doors: doors, now: now, calendar: calendar)
        GroupedPage(M.tasksTitle, closeSections: true) {
            if shown.isEmpty {
                nothing(shown)
            } else {
                waiting(shown)
                if shown.underWay > 0, let work = doors.work {
                    Section { BlockHeading(M.underWay) }
                    work.underWay(openApprovals)
                }
                if shown.hasAhead { ahead(shown, now: now) }
                if !shown.done.isEmpty { doneToday(shown.done) }
                if shown.read == .failed { unread }
            }
            if let actions = doors.actions { WaitingLeftovers(model: actions) }
            if shown.done.isEmpty, shown.opensPast { pastLink }
        }
        .closeRows()
        .environment(\.heldFileStore, workspace.files)
        .modifier(OpensWaitingAnswers(model: doors.actions, opened: $opened, passwordAsk: $passwordAsk) { _ in doors.openChat() })
        .confirmsTimerCancel($cancelling, in: workspace.timers)
        .owedChangeAlert(workspace.owed)
    }

    @ViewBuilder
    private func nothing(_ shown: TasksShown) -> some View {
        switch shown.read {
        case .loading: LoadingState().fillsPage()
        case .failed: unread
        case .loaded: EmptyState(title: M.nothingNow, systemImage: "checkmark", detail: M.nothingNowDetail).fillsPage()
        }
    }

    private var unread: some View {
        LoadFailedState(title: M.tasksUnread) {
            await workspace.loadTasks()
            await doors.actions?.tryAgain()
        }
        .fillsPage()
    }

    @ViewBuilder
    private func waiting(_ shown: TasksShown) -> some View {
        if shown.waits {
            Section { BlockHeading(M.waitingForYou) }
            if let actions = doors.actions {
                WaitingAnswers(model: actions, opened: $opened, passwordAsk: $passwordAsk) { _ in doors.openChat() }
            }
            ForEach(shown.answerable) { OwedCard(store: workspace.owed, item: $0) }
        }
    }

    private func ahead(_ shown: TasksShown, now: Date) -> some View {
        Section {
            BlockHeading(M.comingUp) {
                NavigationLink(value: HerPage.Page.ahead) { DoorLabel(M.allAhead) }
                    .wholeRowLink()
                    .fixedSize()
                    .accessibilityIdentifier("tasks.ahead")
            }
            if shown.upcoming.isEmpty {
                Text(M.nothingSoon)
                    .foregroundStyle(Color.hmMuted)
                    .withoutCard()
            }
            TimerDaySections(store: workspace.timers, timers: shown.upcoming, now: now, cancelling: $cancelling)
        }
    }

    private func doneToday(_ done: [DoneToday]) -> some View {
        Section {
            BlockHeading(M.doneToday) {
                NavigationLink(value: HerPage.Page.past(.matters)) { DoorLabel(M.pastTitle) }
                    .wholeRowLink()
                    .fixedSize()
                    .accessibilityIdentifier("tasks.past")
            }
            ForEach(done) { DoneTodayRow(done: $0) }
        }
    }

    private var pastLink: some View {
        Section {
            NavigationLink(value: HerPage.Page.past(.matters)) {
                DoorLabel(M.pastLink)
                    .frame(maxWidth: .infinity)
            }
            .wholeRowLink()
            .withoutCard(inset: 0)
            .accessibilityIdentifier("tasks.past")
        }
    }
}

@MainActor
struct TasksShown {
    let waits: Bool
    let answerable: [OwedThing]
    let underWay: Int
    let hasAhead: Bool
    let upcoming: [OwnerTimer]
    let done: [DoneToday]
    let opensPast: Bool
    let read: ReadPhase

    init(workspace: HerWorkspace, doors: HerDoors, now: Date, calendar: Calendar) {
        let timers = workspace.timers, owed = workspace.owed
        answerable = owed.answerable
        waits = (doors.actions?.waitingCount ?? 0) > 0 || !owed.answerable.isEmpty
        underWay = doors.work?.jobs() ?? 0
        upcoming = TimerList.upcoming(timers.timers, after: now, calendar: calendar)
        hasAhead = !timers.groups.isEmpty || !owed.waits.isEmpty || !owed.groups.isEmpty || !owed.unanswerable.isEmpty
        done = DoneToday.all(
            finished: doors.work?.finishedToday() ?? [],
            changes: DoneActionList.rounds(workspace.doneActions.entries, on: now, calendar: calendar)
        )
        opensPast = workspace.isAvailable(.past, doors: doors)
        read = Self.read(workspace, doors)
    }

    var isEmpty: Bool { !waits && underWay == 0 && !hasAhead && done.isEmpty }

    private static func read(_ workspace: HerWorkspace, _ doors: HerDoors) -> ReadPhase {
        let timers: ReadPhase = switch workspace.timers.phase {
        case .loading: .loading
        case .failed: .failed
        case .loaded, .unsupported: .loaded
        }
        let owed: ReadPhase = switch workspace.owed.phase {
        case .loading: .loading
        case .failed: .failed
        case .loaded, .unsupported: .loaded
        }
        let changes: ReadPhase = switch workspace.doneActions.phase {
        case .loading: .loading
        case .failed: .failed
        case .loaded, .unsupported: .loaded
        }
        return timers.and(owed).and(changes).and(doors.actions?.pendingPhase ?? .loaded)
    }
}

struct DoneToday: Identifiable {
    let id: String
    let title: String
    let result: String?
    let at: Date
    let page: HerPage.Page

    static func all(finished: [HerWork.Finished], changes: [DoneRound]) -> [DoneToday] {
        let handedOut = finished.reduce(into: Set<String>()) { $0.formUnion($1.runIds) }
        let jobs = finished.map { job in
            let canUndo = changes.contains { job.runIds.contains($0.id) && $0.canUndo }
            return DoneToday(id: job.id, title: job.title, result: line(job.result, canUndo: canUndo), at: job.at, page: .finishedMatter(job.id))
        }
        let alone = changes.filter { !handedOut.contains($0.id) }.compactMap(change)
        return (jobs + alone).sorted { ($0.at, $0.id) > ($1.at, $1.id) }
    }

    private static func change(_ round: DoneRound) -> DoneToday? {
        guard let first = round.entries.first else { return nil }
        let more = round.entries.count - 1
        return DoneToday(
            id: round.id,
            title: M.doneActionListTitle(first),
            result: line(more > 0 ? M.moreChanges(more) : M.doneActionListStatus(first), canUndo: round.canUndo),
            at: round.at,
            page: more > 0 ? .past(.changes) : .of(first)
        )
    }

    private static func line(_ result: String?, canUndo: Bool) -> String? {
        let parts = [result, canUndo ? M.canUndo : nil].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

private struct DoneTodayRow: View {
    let done: DoneToday
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        NavigationLink(value: done.page) {
            HStack(alignment: .firstTextBaseline, spacing: TasksLayout.doneGap) {
                Icon(.check, share: TasksLayout.doneIconShare, of: DesignTokens.TypeScale.body)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] }
                titled {
                    Text(done.title)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(TasksLayout.nameLines)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(done.at, format: TimerText.clock)
                        .font(.footnote)
                        .monospacedDigit()
                }
            }
            .multilineTextAlignment(.leading)
            .foregroundStyle(Color.hmMuted)
            .frame(minHeight: DesignTokens.Size.minTapTarget)
            .contentShape(Rectangle())
        }
        .wholeRowLink()
        .withoutCard()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("tasks.done")
    }

    private func titled(@ViewBuilder _ words: () -> some View) -> some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: TasksLayout.lineGap))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: TasksLayout.doneGap))
        return VStack(alignment: .leading, spacing: TasksLayout.lineGap) {
            layout { words() }
            if let result = done.result {
                Text(result)
                    .font(.subheadline)
                    .lineLimit(TasksLayout.nameLines)
            }
        }
    }
}

struct OwedCard: View {
    let store: OwedStore
    let item: OwedThing

    var body: some View {
        if let option = item.question?.item {
            ConsentCard(
                busy: store.working.contains(item.itemId),
                notice: nil,
                decline: ConsentChoice(label: M.owedDrop) { Task { await store.change(item, .drop) } },
                confirm: ConsentChoice(label: option.label) { Task { await store.accept(item) } }
            ) {
                NavigationLink(value: HerPage.Page.owedThing(item.itemId)) {
                    ConsentHeading(title: item.what, lines: [M.owedNowReady(item.missing)])
                }
                .wholeRowLink()
                .accessibilityIdentifier("owed-\(item.itemId)")
            } extra: {}
        }
    }
}
