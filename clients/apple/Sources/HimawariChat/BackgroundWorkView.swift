import HimawariCore
import HimawariDesign
import SwiftUI

struct BackgroundWorkCapsule: View {
    let strip: OngoingWork.Strip
    var overBudget = 0
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: DesignTokens.Avatar.backgroundPillGap) {
                switch strip {
                case let .waiting(count, ofAll):
                    Text(L.format("background.waiting", count))
                        .foregroundStyle(Color.hmText)
                    if let ofAll {
                        Text(L.format("background.waiting.all", ofAll))
                            .foregroundStyle(Color.hmMuted)
                    }
                case let .working(count):
                    Text(L.format("background.capsule", count))
                        .foregroundStyle(Color.hmText)
                }
                if overBudget > 0 {
                    Text("·")
                        .foregroundStyle(Color.hmMuted)
                    Circle()
                        .fill(Color.hmWarning)
                        .frame(width: DesignTokens.Chat.backgroundAlertDot, height: DesignTokens.Chat.backgroundAlertDot)
                    Text(L.format("background.capsule.over", overBudget))
                        .foregroundStyle(Color.hmText)
                }
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
            }
            .hmType(TypeToken(size: DesignTokens.Avatar.backgroundPillFontSize, weight: 400, lineHeight: nil, face: .system, tracking: 0))
            .padding(.leading, DesignTokens.Avatar.backgroundPillPaddingLeft)
            .padding(.trailing, DesignTokens.Avatar.backgroundPillPaddingRight)
            .frame(height: DesignTokens.Avatar.backgroundPillHeight)
            .glassEffect(.regular.interactive(), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("chat.backgroundWork")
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

public struct BackgroundWorkSheet: View {
    let store: ChatStore
    let threadId: String
    let jump: ((String) -> Void)?
    let openApprovals: () -> Void
    let close: () -> Void
    @Environment(\.calendar) private var calendar
    @Environment(\.chatStopBackground) private var stopBackground
    @Environment(\.chatStopRun) private var stopRun
    @Environment(\.chatApprovalCard) private var approvalCard
    @State private var stopFailed = false
    @State private var stopping: Set<String> = []

    public init(store: ChatStore, threadId: String, jump: ((String) -> Void)? = nil, openApprovals: @escaping () -> Void = {}, close: @escaping () -> Void) {
        self.store = store
        self.threadId = threadId
        self.jump = jump
        self.openApprovals = openApprovals
        self.close = close
    }

    public var body: some View {
        let jobs = store.ongoing(in: threadId).jobs
        let finished = store.backgroundWork?.finishedToday(now: Date(), calendar: calendar) ?? []
        NavigationStack {
            GroupedPage(L.text("background.title")) {
                if jobs.isEmpty {
                    ContentUnavailableView(L.text("background.allDone"), systemImage: "checkmark")
                        .listRowBackground(Color.clear)
                }
                ForEach(jobs) { job in section(job) }
                ForEach(finished) { matter in
                    Section {
                        MatterRow(matter: matter)
                        subthreadRows(matter)
                    } header: {
                        if matter.id == finished.first?.id { Text(L.text("background.doneToday")).foregroundStyle(Color.hmMuted) }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    SystemCloseButton(action: close)
                }
            }
            .navigationDestination(for: SubthreadRoute.self) { route in
                SubthreadPage(store: store, subthreadId: route.subthreadId)
            }
            .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
        }
        .task { await store.refreshBackgroundWork() }
    }

    private func section(_ job: OngoingJob) -> some View {
        Section {
            JobTitle(words: words(of: job), spent: spent(on: job), jump: job.question.flatMap { question in jump.map { jump in { jump(question) } } })
            if let round = job.round {
                NavigationLink {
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
            ForEach(job.matters) { matter in subthreadRows(matter) }
            if canStop(job) {
                Button(L.text("background.stopJob"), role: .destructive) { stop(job) }
                    .foregroundStyle(Color.hmDanger)
                    .disabled(stopping.contains(job.id))
                    .accessibilityIdentifier("background.job.stop")
            }
        }
    }

    private func subthreadRows(_ matter: BackgroundWork.Matter) -> some View {
        ForEach(matter.subthreads) { subthread in
            NavigationLink(value: SubthreadRoute(matter: matter.matter, subthreadId: subthread.subthreadId)) {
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
        }
    }

    private func canStop(_ subthread: BackgroundWork.Subthread) -> Bool {
        subthread.status == .open && stopBackground != nil
    }

    private func words(of job: OngoingJob) -> String {
        if let question = job.question.flatMap({ store.message($0, in: threadId) }), let raw = store.texts[question.contentRef] {
            let shown = MessageReply.quoteLine(raw)
            if !shown.isEmpty { return shown }
        }
        return job.title ?? L.text("background.ownIdea")
    }

    private func spent(on job: OngoingJob) -> String? {
        job.matters.isEmpty ? nil : BackgroundWorkText.spent(job.matters.reduce(0) { $0 + $1.spentMicros })
    }

    private func canStop(_ job: OngoingJob) -> Bool {
        (job.rounds.isEmpty || stopRun != nil) && (job.matters.isEmpty || stopBackground != nil)
    }

    private func stop(_ job: OngoingJob) {
        guard stopping.insert(job.id).inserted else { return }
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
            stopping.remove(job.id)
        }
    }

    private func stop(_ subthread: BackgroundWork.Subthread) {
        guard let stopBackground else { return }
        Task {
            do {
                try await stopBackground(subthread.subthreadId, nil)
            } catch {
                stopFailed = true
            }
            await store.refreshBackgroundWork()
        }
    }

    private func icon(for subthread: BackgroundWork.Subthread) -> IconName {
        if let icon = subthread.doingIcon { return ProcessRowView.icon(icon) }
        guard let run = subthread.runsNewestFirst.first, let step = store.steps(ofRun: run.runId).last else { return .point }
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
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, DesignTokens.Chat.backgroundRowPaddingY)
    }
}

public struct SubthreadRoute: Hashable, Sendable {
    let matter: String
    let subthreadId: String

    public init(matter: String, subthreadId: String) {
        self.matter = matter
        self.subthreadId = subthreadId
    }
}

private struct MatterRow: View {
    let matter: BackgroundWork.Matter

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(matter.matter)
                .hmType(DesignTokens.TypeScale.rowAction)
                .foregroundStyle(matter.isOpen ? Color.hmText : Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(BackgroundWorkText.spent(matter.spentMicros))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .monospacedDigit()
        }
        .padding(.vertical, DesignTokens.Chat.backgroundCardHeaderPaddingY)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

struct SubthreadRow: View {
    let subthread: BackgroundWork.Subthread
    let icon: IconName

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Icon(icon, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(BackgroundWorkText.name(subthread))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                if let detail = BackgroundWorkText.detail(subthread) {
                    Text(detail)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let tag = subthread.tag {
                BackgroundTag(tag: tag)
            }
        }
        .padding(.vertical, DesignTokens.Chat.backgroundRowPaddingY)
        .contentShape(Rectangle())
    }
}

private struct BackgroundTag: View {
    let tag: BackgroundWorkTag

    var body: some View {
        Text(BackgroundWorkText.tag(tag))
            .hmType(DesignTokens.TypeScale.caption)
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
    @State private var exchangesOpen: Bool
    @State private var openedExchange: Int?

    public init(store: ChatStore, subthreadId: String, work: BackgroundWork? = nil, exchangesOpen: Bool = false) {
        self.store = store
        self.subthreadId = subthreadId
        self.work = work
        _exchangesOpen = State(initialValue: exchangesOpen)
    }

    public var body: some View {
        ScrollView {
            if let subthread {
                VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundPageGap) {
                    crumbs
                    if !subthread.tasks.isEmpty { plan(subthread) }
                    if let progress = subthread.progress, !progress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        latest(progress, at: subthread.progressAt)
                    }
                    if !subthread.runs.isEmpty { process(subthread) }
                    if !subthread.exchanges.isEmpty { exchanges(subthread) }
                    Text(L.text("background.readOnly"))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .frame(maxWidth: .infinity)
                }
                .padding(.horizontal, DesignTokens.Size.sheetPaddingHorizontal)
                .padding(.bottom, DesignTokens.Size.sheetPaddingBottom)
            }
        }
        .scrollIndicators(.hidden)
        .background(Color.hmBackground)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .principal) {
                if let subthread {
                    VStack(spacing: 0) {
                        Text(BackgroundWorkText.name(subthread))
                            .hmType(DesignTokens.TypeScale.navTitle)
                            .foregroundStyle(Color.hmText)
                        header(subthread)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                }
            }
        }
    }

    private var source: BackgroundWork? { work ?? store.backgroundWork }

    private var subthread: BackgroundWork.Subthread? { source?.subthread(subthreadId) }

    private var matter: String? {
        source?.matters.first { $0.subthreads.contains { $0.subthreadId == subthreadId } }?.matter
    }

    private var crumbs: some View {
        let names = [L.text("tasks.crumb.main")] + (source?.path(to: subthreadId).map(BackgroundWorkText.name) ?? [])
        return Text(names.joined(separator: " › "))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .lineLimit(2)
            .accessibilityIdentifier("subthread.crumbs")
    }

    private func header(_ subthread: BackgroundWork.Subthread) -> some View {
        HStack(spacing: 0) {
            Text((matter ?? "") + " · ")
                .foregroundStyle(Color.hmMuted)
            Text(BackgroundWorkText.budgetLine(spent: subthread.spentMicros, budget: subthread.budgetMicros))
                .foregroundStyle(subthread.nearBudget ? Color.hmText : Color.hmMuted)
                .monospacedDigit()
        }
        .hmType(DesignTokens.TypeScale.caption)
        .lineLimit(1)
    }

    private func section<Content: View>(_ title: String?, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundSectionGap) {
            if let title {
                Text(title)
                    .hmType(DesignTokens.TypeScale.groupLabel)
                    .foregroundStyle(Color.hmMuted)
            }
            VStack(alignment: .leading, spacing: 0) { content() }
                .padding(.horizontal, DesignTokens.Size.cardPaddingX)
                .padding(.vertical, DesignTokens.Chat.backgroundCardPaddingY)
                .frame(maxWidth: .infinity, alignment: .leading)
                .hmRaised(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous), fill: Color.hmSurface, shadow: DesignTokens.Shadows.lift)
        }
    }

    private func plan(_ subthread: BackgroundWork.Subthread) -> some View {
        section(L.text("background.plan")) {
            ForEach(Array(subthread.tasks.enumerated()), id: \.element.id) { index, task in
                HStack(spacing: DesignTokens.Size.rowGap) {
                    taskMark(task.status)
                        .frame(width: DesignTokens.IconSize.processRow, height: DesignTokens.IconSize.processRow)
                    Text(taskText(task))
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(task.status == .completed ? Color.hmMuted : Color.hmText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, DesignTokens.Chat.backgroundStepPaddingY)
                .overlay(alignment: .bottom) {
                    if index < subthread.tasks.count - 1 { RowSeparator() }
                }
            }
        }
    }

    @ViewBuilder
    private func taskMark(_ status: BackgroundWork.TaskItem.Status) -> some View {
        switch status {
        case .completed:
            Icon(.check, size: DesignTokens.IconSize.processRow).foregroundStyle(Color.hmMuted)
        case .inProgress:
            ProgressView().controlSize(.small)
        case .pending:
            Circle().strokeBorder(Color.hmMuted, lineWidth: DesignTokens.IconSize.stroke)
                .padding(DesignTokens.Chat.backgroundTagPaddingY)
        }
    }

    private func taskText(_ task: BackgroundWork.TaskItem) -> String {
        let subject = task.subject ?? ""
        guard task.status == .inProgress else { return subject }
        return task.activeForm.flatMap { $0.isEmpty ? nil : $0 } ?? subject
    }

    private func latest(_ progress: String, at: Date?) -> some View {
        section(L.text("background.latest")) {
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(progress)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .textSelection(.enabled)
                if let at {
                    Text(BackgroundWorkText.dayTime(at))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .padding(.vertical, DesignTokens.Chat.backgroundStepPaddingY)
        }
    }

    private func process(_ subthread: BackgroundWork.Subthread) -> some View {
        let runs = subthread.runs.sorted { $0.startedAt < $1.startedAt }
        return section(L.text("background.process")) {
            ForEach(Array(runs.enumerated()), id: \.element.id) { index, run in
                if runs.count > 1 {
                    Text(L.format("background.run", BackgroundWorkText.dayTime(run.startedAt)))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .padding(.top, index == 0 ? 0 : DesignTokens.Chat.backgroundStepPaddingY)
                        .padding(.bottom, DesignTokens.Chat.backgroundRowLineGap)
                }
                runSteps(run)
                if index < runs.count - 1 { RowSeparator() }
            }
        }
    }

    private func runSteps(_ run: BackgroundWork.Run) -> some View {
        let steps = store.steps(ofRun: run.runId)
        let rows = StepTreeRow.rows(runId: run.runId, steps: steps, work: source, under: subthreadId)
        return VStack(spacing: 0) {
            ForEach(rows) { row in
                StepTreeRowLink(store: store, row: row, threadId: subthreadId, work: source)
                    .buttonStyle(.pressable)
            }
        }
        .task(id: run.updatedAt) { await store.loadExecution(run.runId, in: subthreadId) }
    }

    private func exchanges(_ subthread: BackgroundWork.Subthread) -> some View {
        let items = subthread.exchangesInOrder
        return section(nil) {
            Button {
                exchangesOpen.toggle()
                if !exchangesOpen { openedExchange = nil }
            } label: {
                HStack {
                    Text(L.format("background.exchanges.count", items.count))
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Icon(exchangesOpen ? .chevronDown : .chevronRight, size: DesignTokens.IconSize.chevron)
                        .foregroundStyle(Color.hmMuted)
                }
                .padding(.vertical, DesignTokens.Chat.backgroundStepPaddingY)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            if exchangesOpen {
                ForEach(Array(items.enumerated()), id: \.offset) { index, exchange in
                    RowSeparator()
                    Button {
                        openedExchange = openedExchange == index ? nil : index
                    } label: {
                        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                            Text(BackgroundWorkText.exchangeTitle(exchange))
                                .hmType(DesignTokens.TypeScale.caption)
                                .foregroundStyle(Color.hmMuted)
                            Text(exchange.text)
                                .hmType(DesignTokens.TypeScale.body)
                                .foregroundStyle(Color.hmText)
                                .lineLimit(openedExchange == index ? nil : 2)
                                .multilineTextAlignment(.leading)
                            Text(BackgroundWorkText.dayTime(exchange.at))
                                .hmType(DesignTokens.TypeScale.caption)
                                .foregroundStyle(Color.hmMuted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, DesignTokens.Chat.backgroundStepPaddingY)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.pressable)
                }
            }
        }
    }
}
