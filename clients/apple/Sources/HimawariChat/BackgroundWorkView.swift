import HimawariCore
import HimawariDesign
import SwiftUI

struct BackgroundWorkCapsule: View {
    let strip: OngoingWork.Strip
    var overBudget = 0
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var title: String {
        switch strip {
        case let .waiting(count, _): L.format("background.waiting", count)
        case let .working(count): L.format("background.capsule", count)
        }
    }

    private var ofAll: String? {
        guard case let .waiting(_, all?) = strip else { return nil }
        return L.format("background.waiting.all", all)
    }

    private var over: String? {
        overBudget > 0 ? L.format("background.capsule.over", overBudget) : nil
    }

    private var spoken: String {
        [[title, ofAll].compactMap { $0 }.joined(separator: " "), over].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Button(action: open) {
            HStack(spacing: DesignTokens.Avatar.backgroundPillGap) {
                if dynamicTypeSize.isAccessibilitySize { stackedWords } else { words }
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
            }
            .hmType(TypeToken(size: DesignTokens.Avatar.backgroundPillFontSize, weight: 400, lineHeight: nil, face: .system, tracking: 0))
            .padding(.leading, DesignTokens.Avatar.backgroundPillPaddingLeft)
            .padding(.trailing, DesignTokens.Avatar.backgroundPillPaddingRight)
            .headerPill(.regular.interactive())
        }
        .buttonStyle(.pressable)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: spoken))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("chat.backgroundWork")
        .headerPillHalo()
    }

    @ViewBuilder
    private var words: some View {
        Text(title)
            .foregroundStyle(Color.hmText)
            .lineLimit(1)
        if let ofAll {
            Text(ofAll)
                .foregroundStyle(Color.hmMuted)
                .fixedSize()
        }
        if let over {
            Text("·")
                .foregroundStyle(Color.hmMuted)
            warning(over)
        }
    }

    private var stackedWords: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
            if let ofAll {
                Text(ofAll)
                    .foregroundStyle(Color.hmMuted)
            }
            if let over {
                HStack(spacing: DesignTokens.Avatar.backgroundPillGap) { warning(over) }
            }
        }
        .multilineTextAlignment(.leading)
    }

    @ViewBuilder
    private func warning(_ words: String) -> some View {
        Circle()
            .fill(Color.hmWarning)
            .frame(width: DesignTokens.Chat.backgroundAlertDot, height: DesignTokens.Chat.backgroundAlertDot)
        Text(words)
            .foregroundStyle(Color.hmText)
    }
}

enum BackgroundWorkText {
    static func money(_ micros: Int) -> String {
        MicroDollars.dollars(micros).map { L.format("background.dollars", $0) } ?? L.text("background.dollars.tiny")
    }

    static func spent(_ micros: Int) -> String {
        MicroDollars.dollars(micros) == nil ? L.text("background.spent.tiny") : L.format("background.spent", money(micros))
    }

    static func budgetLine(spent: Int, budget: Int) -> String {
        MicroDollars.dollars(spent) == nil
            ? L.format("background.budgetLine.tiny", money(budget))
            : L.format("background.budgetLine", money(spent), money(budget))
    }

    static func name(_ subthread: BackgroundWork.Subthread) -> String {
        subthread.title ?? L.text("background.untitled")
    }

    static func place(_ subthread: BackgroundWork.Subthread) -> String {
        subthread.onlineComputer == true ? L.text("online.title") : name(subthread)
    }

    static func starter(_ subthread: BackgroundWork.Subthread) -> String? {
        guard subthread.isTaskRoot, let startedBy = subthread.startedBy else { return nil }
        return switch startedBy {
        case .owner: L.text("background.startedBy.owner")
        case .himawari: L.text("background.startedBy.himawari")
        }
    }

    static func detail(_ subthread: BackgroundWork.Subthread) -> String? {
        let step = subthread.step.map { L.format("background.step", $0.current, $0.total) }
        let parts = [subthread.currentDoing, step].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    static func tag(_ tag: BackgroundWorkTag) -> String {
        switch tag {
        case .waitingApproval: L.text("background.tag.waitingApproval")
        case .working: L.text("background.tag.working")
        case .waitingAnswer: L.text("background.tag.waitingAnswer")
        case .waitingResult: L.text("background.tag.waitingResult")
        case .overBudget: L.text("background.tag.overBudget")
        case .done: L.text("background.tag.done")
        case .stopped: L.text("background.tag.stopped")
        }
    }

    static func exchangeTitle(_ exchange: BackgroundWork.Exchange) -> String {
        switch (exchange.direction, exchange.kind) {
        case (_, .resultBoard): L.text("background.exchange.resultBoard")
        case (.toSubthread, .brief): L.text("background.exchange.brief")
        case (.toSubthread, _): L.text("background.exchange.message")
        case (.toMain, .question): L.text("background.exchange.question")
        case (.toMain, .stuck): L.text("background.exchange.stuck")
        case (.toMain, .result): L.text("background.exchange.result")
        case (.toMain, .budget): L.text("background.exchange.budget")
        case (.toMain, _): L.text("background.exchange.progress")
        }
    }

    static func time(_ date: Date) -> String {
        date.formatted(.dateTime.hour().minute())
    }

    static func dayTime(_ date: Date) -> String {
        date.formatted(.dateTime.month().day().hour().minute())
    }
}

public struct OngoingJobSections: View {
    let store: ChatStore
    let threadId: String
    let openApprovals: () -> Void
    let close: () -> Void

    public init(store: ChatStore, threadId: String, openApprovals: @escaping () -> Void, close: @escaping () -> Void) {
        self.store = store
        self.threadId = threadId
        self.openApprovals = openApprovals
        self.close = close
    }

    public var body: some View {
        let jobs = store.ongoing(in: threadId).jobs
        ForEach(jobs) { job in
            Section {
                OngoingJobRows(store: store, threadId: threadId, job: job, openApprovals: openApprovals, close: close)
            } header: {
                if job.id == jobs.first?.id { Text(L.text("background.underWay")).foregroundStyle(Color.hmMuted) }
            }
        }
    }
}

public struct FinishedTodaySections: View {
    let store: ChatStore

    public init(store: ChatStore) {
        self.store = store
    }

    public var body: some View {
        let finished = store.finishedToday
        ForEach(finished) { matter in
            Section {
                MatterRow(matter: matter)
                SubthreadRows(store: store, matter: matter)
            } header: {
                if matter.id == finished.first?.id { Text(L.text("background.doneToday")).foregroundStyle(Color.hmMuted) }
            }
        }
    }
}

#if os(macOS)
struct BackgroundWorkPage: View {
    let store: ChatStore
    let threadId: String
    let openApprovals: () -> Void

    var body: some View {
        GroupedPage(L.text("background.title")) {
            if store.ongoing(in: threadId).jobs.isEmpty {
                UnavailableState(L.text("background.allDone"), systemImage: "checkmark")
                    .listRowBackground(Color.clear)
            }
            OngoingJobSections(store: store, threadId: threadId, openApprovals: openApprovals, close: {})
            FinishedTodaySections(store: store)
        }
        .task { await store.refreshBackgroundWork() }
    }
}
#endif

private struct OngoingJobRows: View {
    let store: ChatStore
    let threadId: String
    let job: OngoingJob
    let openApprovals: () -> Void
    let close: () -> Void
    @Environment(\.chatStopBackground) private var stopBackground
    @Environment(\.chatStopRun) private var stopRun
    @Environment(\.chatApprovalCard) private var approvalCard
    @State private var stopFailed = false
    @State private var stopping = false

    var body: some View {
        JobTitle(words: words, spent: spent, jump: jump)
        if let round = job.round {
            PageLink {
                RoundPage(store: store, threadId: round.threadId, runId: round.run.runId)
            } label: {
                ProcessRowView(line: round.progress.line, step: store.steps(ofRun: round.run.runId).last)
            }
            .accessibilityIdentifier("background.job.line")
            .task(id: round.run.runId) { await store.showExecution(round.run.runId, in: round.threadId) }
        }
        if let approvalCard {
            ForEach(job.waitingRuns, id: \.self) { runId in
                approvalCard(runId, openApprovals, close)
            }
        }
        ForEach(job.matters) { matter in SubthreadRows(store: store, matter: matter) }
        if canStop {
            Button(L.text("background.stopJob"), role: .destructive, action: stop)
                .foregroundStyle(Color.hmDanger)
                .rowButton()
                .disabled(stopping)
                .accessibilityIdentifier("background.job.stop")
                .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
        }
    }

    private var jump: (() -> Void)? {
        guard let question = job.question, store.canReveal(messageId: question, in: threadId) else { return nil }
        return {
            close()
            store.reveal(messageId: question, in: threadId)
        }
    }

    private var words: String {
        if let question = job.question.flatMap({ store.message($0, in: threadId) }), let raw = store.texts[question.contentRef] {
            let shown = MessageReply.quoteLine(raw)
            if !shown.isEmpty { return shown }
        }
        return job.title ?? L.text("background.ownIdea")
    }

    private var spent: String? {
        job.matters.isEmpty ? nil : BackgroundWorkText.spent(job.matters.reduce(0) { $0 + $1.spentMicros })
    }

    private var canStop: Bool {
        (job.rounds.isEmpty || stopRun != nil) && (job.matters.isEmpty || stopBackground != nil)
    }

    private func stop() {
        guard !stopping else { return }
        stopping = true
        Haptics.shared.report(.stopPressed)
        Task {
            do {
                for round in job.rounds { try await stopRun?(round.threadId, round.run) }
                for matter in job.matters { try await stopBackground?(threadId, matter.matter) }
            } catch {
                stopFailed = true
            }
            await store.load(threadId)
            await store.refreshBackgroundWork()
            stopping = false
        }
    }
}

private struct SubthreadRows: View {
    let store: ChatStore
    let matter: BackgroundWork.Matter
    @Environment(\.chatStopBackground) private var stopBackground
    @State private var failedStop: String?

    var body: some View {
        ForEach(matter.subthreads) { subthread in
            PageLink {
                SubthreadPage(store: store, subthreadId: subthread.subthreadId)
            } label: {
                SubthreadRow(subthread: subthread, icon: icon(for: subthread))
                    .padding(.leading, CGFloat(matter.depth(of: subthread)) * DesignTokens.Chat.backgroundLayerIndent)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if canStop(subthread) {
                    Button(role: .destructive) { stop(subthread) } label: { Label(L.text("background.stop"), systemImage: "stop.circle") }
                }
            }
            .contextMenu {
                if canStop(subthread) {
                    Button(role: .destructive) { stop(subthread) } label: { Label(L.text("background.stop"), systemImage: "stop.circle") }
                }
            }
            .task(id: subthread.runsNewestFirst.first?.runId) {
                guard let run = subthread.runsNewestFirst.first else { return }
                await store.loadExecution(run.runId, in: subthread.subthreadId)
            }
            .alert(L.text("background.stopFailed"), isPresented: Binding(get: { failedStop == subthread.subthreadId }, set: { if !$0 { failedStop = nil } })) {}
        }
    }

    private func canStop(_ subthread: BackgroundWork.Subthread) -> Bool {
        subthread.status == .open && stopBackground != nil
    }

    private func stop(_ subthread: BackgroundWork.Subthread) {
        guard let stopBackground else { return }
        Task {
            do {
                try await stopBackground(subthread.subthreadId, nil)
            } catch {
                failedStop = subthread.subthreadId
            }
            await store.refreshBackgroundWork()
        }
    }

    private func icon(for subthread: BackgroundWork.Subthread) -> IconName {
        if let icon = subthread.doingIcon { return ProcessRowView.icon(icon) }
        guard let run = subthread.runsNewestFirst.first, let step = store.steps(ofRun: run.runId).last else { return .subtask }
        return ProcessRowView.icon(step.icon)
    }
}

private struct JobTitle: View {
    let words: String
    let spent: String?
    let jump: (() -> Void)?

    var body: some View {
        if let jump {
            Button(action: jump) {
                HStack(spacing: DesignTokens.Size.rowGap) {
                    title
                    Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .rowButton()
            .accessibilityHint(Text(L.text("background.jump.hint")))
            .accessibilityIdentifier("background.job.title")
        } else {
            title
        }
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(words)
                .hmType(DesignTokens.TypeScale.rowAction)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            if let spent {
                Text(spent)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, DesignTokens.Chat.backgroundRowPaddingY)
    }
}

private struct MatterRow: View {
    let matter: BackgroundWork.Matter

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(matter.matter)
                .font(.headline)
                .foregroundStyle(matter.isOpen ? Color.hmText : Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(BackgroundWorkText.spent(matter.spentMicros))
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
                .monospacedDigit()
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

struct SubthreadRow: View {
    let subthread: BackgroundWork.Subthread
    let icon: IconName
    @Environment(\.dynamicTypeSize) private var typeSize

    private var tagPlacement: AnyLayout {
        typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: DesignTokens.Size.rowGap))
            : AnyLayout(HStackLayout(spacing: DesignTokens.Size.rowGap))
    }

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Icon(icon, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            tagPlacement {
                words
                if let tag = subthread.tag {
                    BackgroundTag(tag: tag)
                }
            }
        }
        .contentShape(Rectangle())
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(BackgroundWorkText.name(subthread))
                .foregroundStyle(Color.hmText)
            if let starter = BackgroundWorkText.starter(subthread) {
                Text(starter)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
            }
            if let detail = BackgroundWorkText.detail(subthread) {
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct BackgroundTag: View {
    let tag: BackgroundWorkTag

    var body: some View {
        Text(BackgroundWorkText.tag(tag))
            .font(.footnote)
            .foregroundStyle(tint)
            .padding(.horizontal, DesignTokens.Chat.backgroundTagPaddingX)
            .padding(.vertical, DesignTokens.Chat.backgroundTagPaddingY)
            .background(Color.hmFill, in: Capsule())
    }

    private var tint: Color {
        switch tag {
        case .done, .stopped: .hmMuted
        case .overBudget, .waitingApproval, .working, .waitingAnswer, .waitingResult: .hmText
        }
    }
}

public struct SubthreadPage: View {
    let store: ChatStore
    let subthreadId: String
    let work: BackgroundWork?
    let exchangesOpen: Bool
    @Environment(\.chatStopBackground) private var stopBackground
    @State private var stopping = false
    @State private var stopFailed = false

    public init(store: ChatStore, subthreadId: String, work: BackgroundWork? = nil, exchangesOpen: Bool = false) {
        self.store = store
        self.subthreadId = subthreadId
        self.work = work
        self.exchangesOpen = exchangesOpen
    }

    public var body: some View {
        GroupedPage(subthread.map(BackgroundWorkText.place) ?? "") {
            SubthreadSections(store: store, subthreadId: subthreadId, work: work, exchangesOpen: exchangesOpen)
            if work == nil, subthread?.own != nil, subthread?.status == .open, let stopBackground {
                stopRow(stopBackground)
            }
        }
        .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
        .loadsOnlineComputer(of: subthread, in: store)
    }

    private var subthread: BackgroundWork.Subthread? { (work ?? store.backgroundWork)?.subthread(subthreadId) }

    private func stopRow(_ stop: @escaping @MainActor @Sendable (_ threadId: String, _ matter: String?) async throws -> Void) -> some View {
        Section {
            Button(role: .destructive) {
                stopping = true
                Task {
                    do {
                        try await stop(subthreadId, nil)
                    } catch {
                        stopFailed = true
                    }
                    await store.refreshBackgroundWork()
                    stopping = false
                }
            } label: {
                Text(L.text("background.stop")).foregroundStyle(Color.hmDanger)
            }
            .disabled(stopping)
            .accessibilityIdentifier("subthread.stop")
        }
    }
}

struct SubthreadSections: View {
    let store: ChatStore
    let subthreadId: String
    let work: BackgroundWork?
    @State private var exchangesOpen: Bool
    @State private var openedExchange: Int?

    init(store: ChatStore, subthreadId: String, work: BackgroundWork? = nil, exchangesOpen: Bool = false) {
        self.store = store
        self.subthreadId = subthreadId
        self.work = work
        _exchangesOpen = State(initialValue: exchangesOpen)
    }

    var body: some View {
        if let subthread {
            about(subthread)
            if let own = subthread.own { origin(own) }
            if subthread.onlineComputer == true { OnlineComputerRecord(store: store, subthread: subthread) }
            if !subthread.tasks.isEmpty { plan(subthread) }
            if let outcome = subthread.outcome { result(outcome) }
            if let progress = subthread.progress, !progress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                latest(progress, at: subthread.progressAt)
            }
            process(subthread)
            if !subthread.exchanges.isEmpty, subthread.onlineComputer != true { exchanges(subthread) }
        }
    }

    private var source: BackgroundWork? { work ?? store.backgroundWork }

    private var subthread: BackgroundWork.Subthread? { source?.subthread(subthreadId) }

    private var matter: String? {
        source?.matters.first { $0.subthreads.contains { $0.subthreadId == subthreadId } }?.matter
    }

    private var crumbs: String {
        ([L.text("tasks.crumb.main")] + (source?.path(to: subthreadId).map(BackgroundWorkText.name) ?? [])).joined(separator: " › ")
    }

    private func about(_ subthread: BackgroundWork.Subthread) -> some View {
        Section {
            Text(crumbs)
                .foregroundStyle(Color.hmText)
                .accessibilityIdentifier("subthread.crumbs")
            LabeledContent {
                Text(BackgroundWorkText.budgetLine(spent: subthread.spentMicros, budget: subthread.budgetMicros))
                    .foregroundStyle(subthread.nearBudget ? Color.hmText : Color.hmMuted)
                    .monospacedDigit()
            } label: {
                Text(matter ?? "").foregroundStyle(Color.hmText)
            }
        } footer: {
            Text(L.text("background.readOnly")).foregroundStyle(Color.hmMuted)
        }
    }

    private func heading(_ title: String) -> some View {
        Text(title).foregroundStyle(Color.hmMuted)
    }

    private func noted(_ title: String, _ note: String?) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(title)
                .foregroundStyle(Color.hmText)
            if let note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .textSelection(.enabled)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func origin(_ own: BackgroundWork.Subthread.OwnIdea) -> some View {
        Section {
            noted(L.text("background.startedBy.himawari"), own.basis.map { L.format("background.own.basis", $0) })
                .accessibilityIdentifier("subthread.origin")
        }
    }

    private func result(_ outcome: OwnWorkOutcome) -> some View {
        Section {
            outcomeRow(outcome)
                .accessibilityIdentifier("subthread.outcome")
        } header: {
            heading(L.text("background.own.result"))
        }
    }

    @ViewBuilder
    private func outcomeRow(_ outcome: OwnWorkOutcome) -> some View {
        switch outcome {
        case .told: noted(L.text("background.own.told"), nil)
        case let .keptQuiet(reason): noted(L.text("background.own.keptQuiet"), reason)
        }
    }

    private func plan(_ subthread: BackgroundWork.Subthread) -> some View {
        Section {
            ForEach(subthread.tasks) { task in
                HStack(spacing: DesignTokens.Size.rowGap) {
                    taskMark(task.status)
                        .frame(width: DesignTokens.IconSize.taskMark, height: DesignTokens.IconSize.taskMark)
                    Text(taskText(task))
                        .foregroundStyle(task.status == .completed ? Color.hmMuted : Color.hmText)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(taskText(task))
                .accessibilityValue(taskState(task.status))
            }
        } header: {
            heading(L.text("background.plan"))
        }
    }

    @ViewBuilder
    private func taskMark(_ status: BackgroundWork.TaskItem.Status) -> some View {
        switch status {
        case .completed:
            Icon(.check, size: DesignTokens.IconSize.taskMark).foregroundStyle(Color.hmMuted)
        case .inProgress:
            ProgressView().controlSize(.small)
        case .pending:
            Circle().strokeBorder(Color.hmMuted, lineWidth: DesignTokens.IconSize.stroke)
                .padding(DesignTokens.Chat.backgroundTagPaddingY)
        }
    }

    private func taskState(_ status: BackgroundWork.TaskItem.Status) -> String {
        switch status {
        case .completed: L.text("background.tag.done")
        case .inProgress: L.text("background.underWay")
        case .pending: L.text("background.plan.pending")
        }
    }

    private func taskText(_ task: BackgroundWork.TaskItem) -> String {
        let subject = task.subject ?? ""
        guard task.status == .inProgress else { return subject }
        return task.activeForm.flatMap { $0.isEmpty ? nil : $0 } ?? subject
    }

    private func latest(_ progress: String, at: Date?) -> some View {
        Section {
            Text(progress)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
        } header: {
            heading(L.text("background.latest"))
        } footer: {
            if let at { heading(BackgroundWorkText.dayTime(at)) }
        }
    }

    private func process(_ subthread: BackgroundWork.Subthread) -> some View {
        let runs = subthread.runs.sorted { $0.startedAt < $1.startedAt }
        return ForEach(runs) { run in
            Section {
                runSteps(run)
            } header: {
                heading(StepTally(store.steps(ofRun: run.runId)).after(runs.count > 1 ? L.format("background.run", BackgroundWorkText.dayTime(run.startedAt)) : L.text("background.process")))
                    .task(id: run.updatedAt) { await store.loadExecution(run.runId, in: subthreadId) }
            }
        }
    }

    private func runSteps(_ run: BackgroundWork.Run) -> some View {
        let steps = store.steps(ofRun: run.runId)
        return ForEach(StepTreeRow.rows(runId: run.runId, steps: steps, work: source, under: subthreadId)) { row in
            StepTreeRowLink(store: store, row: row, threadId: subthreadId, work: source)
        }
    }

    private func exchanges(_ subthread: BackgroundWork.Subthread) -> some View {
        let items = subthread.exchangesInOrder
        return Section {
            Button {
                exchangesOpen.toggle()
                if !exchangesOpen { openedExchange = nil }
            } label: {
                HStack(spacing: DesignTokens.Size.rowGap) {
                    Text(L.format("background.exchanges.count", items.count))
                        .foregroundStyle(Color.hmText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Icon(exchangesOpen ? .chevronDown : .chevronRight, size: DesignTokens.IconSize.chevron)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .rowButton()
            if exchangesOpen {
                ForEach(Array(items.enumerated()), id: \.offset) { index, exchange in
                    Button {
                        openedExchange = openedExchange == index ? nil : index
                    } label: {
                        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                            Text(BackgroundWorkText.exchangeTitle(exchange))
                                .font(.footnote)
                                .foregroundStyle(Color.hmMuted)
                            Text(exchange.text)
                                .foregroundStyle(Color.hmText)
                                .lineLimit(openedExchange == index ? nil : 2)
                                .multilineTextAlignment(.leading)
                            Text(BackgroundWorkText.dayTime(exchange.at))
                                .font(.footnote)
                                .foregroundStyle(Color.hmMuted)
                        }
                    }
                    .rowButton()
                }
            }
        }
    }
}
