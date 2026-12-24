import HimawariCore
import HimawariDesign
import SwiftUI

struct BackgroundWorkCapsule: View {
    let work: BackgroundWork
    let open: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button(action: open) {
            HStack(spacing: DesignTokens.Avatar.backgroundPillGap) {
                if let now = work.workingNow, let icon = now.doingIcon {
                    Icon(ProcessRowView.icon(icon), size: DesignTokens.IconSize.chevron)
                        .foregroundStyle(Color.hmText)
                        .symbolEffect(.pulse, options: .repeat(.continuous), isActive: !reduceMotion)
                    Text(now.currentDoing ?? BackgroundWorkText.name(now))
                        .foregroundStyle(Color.hmText)
                        .lineLimit(1)
                    if work.openMatterCount > 1 {
                        Text(L.format("background.capsule.andMore", work.openMatterCount))
                            .foregroundStyle(Color.hmMuted)
                            .fixedSize()
                    }
                } else {
                    if work.isWorking {
                        Icon(.working, size: DesignTokens.IconSize.chevron)
                            .foregroundStyle(Color.hmText)
                            .symbolEffect(.variableColor.iterative.dimInactiveLayers.nonReversing, options: .repeat(.continuous), isActive: !reduceMotion)
                    }
                    Text(L.format("background.capsule", work.openMatterCount))
                        .foregroundStyle(Color.hmText)
                }
                if work.overBudgetCount > 0 {
                    Text("·")
                        .foregroundStyle(Color.hmMuted)
                    Circle()
                        .fill(Color.hmWarning)
                        .frame(width: DesignTokens.Chat.backgroundAlertDot, height: DesignTokens.Chat.backgroundAlertDot)
                    Text(L.format("background.capsule.over", work.overBudgetCount))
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
    let threadId: String?
    let close: () -> Void

    public init(store: ChatStore, threadId: String? = nil, close: @escaping () -> Void) {
        self.store = store
        self.threadId = threadId
        self.close = close
    }

    public var body: some View {
        NavigationStack {
            BackgroundWorkPage(store: store, threadId: threadId)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SystemCloseButton(action: close)
                    }
                }
        }
    }
}

struct BackgroundWorkPage: View {
    let store: ChatStore
    let threadId: String?
    @Environment(\.calendar) private var calendar
    @Environment(\.chatStopBackground) private var stopBackground
    @State private var stopFailed = false

    var body: some View {
        GroupedPage(L.text("background.title")) {
            ForEach(matters) { matter in
                Section {
                    MatterRow(matter: matter)
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            stopButton(threadId, matter: matter.matter, open: matter.isOpen)
                        }
                        .contextMenu {
                            stopButton(threadId, matter: matter.matter, open: matter.isOpen)
                        }
                    ForEach(matter.subthreads) { subthread in
                        PageLink {
                            SubthreadPage(store: store, subthreadId: subthread.subthreadId)
                        } label: {
                            SubthreadRow(subthread: subthread, icon: icon(for: subthread))
                                .padding(.leading, CGFloat(matter.depth(of: subthread)) * DesignTokens.Chat.backgroundLayerIndent)
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            stopButton(subthread.subthreadId, open: subthread.status == .open)
                        }
                        .contextMenu {
                            stopButton(subthread.subthreadId, open: subthread.status == .open)
                        }
                        .task(id: subthread.runsNewestFirst.first?.runId) {
                            guard let run = subthread.runsNewestFirst.first else { return }
                            await store.loadExecution(run.runId, in: subthread.subthreadId)
                        }
                    }
                }
            }
        }
        .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
        .task { await store.refreshBackgroundWork() }
    }

    private var matters: [BackgroundWork.Matter] {
        store.backgroundWork?.visibleMatters(now: Date(), calendar: calendar) ?? []
    }

    @ViewBuilder private func stopButton(_ threadId: String?, matter: String? = nil, open: Bool) -> some View {
        if open, let threadId, stopBackground != nil {
            Button(role: .destructive) {
                stop(threadId, matter: matter)
            } label: {
                Label(L.text("background.stop"), systemImage: "stop.circle")
            }
        }
    }

    private func stop(_ threadId: String, matter: String?) {
        guard let stopBackground else { return }
        Task {
            do {
                try await stopBackground(threadId, matter)
            } catch {
                stopFailed = true
            }
            await store.refreshBackgroundWork()
        }
    }

    private func icon(for subthread: BackgroundWork.Subthread) -> IconName {
        if let icon = subthread.doingIcon { return ProcessRowView.icon(icon) }
        guard let run = subthread.runsNewestFirst.first,
              let step = ProcessLine.steps(from: store.executions[run.runId] ?? []).last
        else { return .subtask }
        return ProcessRowView.icon(step.icon)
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

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Icon(icon, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(BackgroundWorkText.name(subthread))
                    .foregroundStyle(Color.hmText)
                if let detail = BackgroundWorkText.detail(subthread) {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let tag = subthread.tag {
                BackgroundTag(tag: tag)
            }
        }
        .contentShape(Rectangle())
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

    public init(store: ChatStore, subthreadId: String, work: BackgroundWork? = nil, exchangesOpen: Bool = false) {
        self.store = store
        self.subthreadId = subthreadId
        self.work = work
        self.exchangesOpen = exchangesOpen
    }

    public var body: some View {
        GroupedPage((work ?? store.backgroundWork)?.subthread(subthreadId).map(BackgroundWorkText.name) ?? "") {
            SubthreadSections(store: store, subthreadId: subthreadId, work: work, exchangesOpen: exchangesOpen)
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
            if !subthread.tasks.isEmpty { plan(subthread) }
            if let progress = subthread.progress, !progress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                latest(progress, at: subthread.progressAt)
            }
            process(subthread)
            if !subthread.exchanges.isEmpty { exchanges(subthread) }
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

    private func plan(_ subthread: BackgroundWork.Subthread) -> some View {
        Section {
            ForEach(subthread.tasks) { task in
                HStack(spacing: DesignTokens.Size.rowGap) {
                    taskMark(task.status)
                        .frame(width: DesignTokens.IconSize.processRow, height: DesignTokens.IconSize.processRow)
                    Text(taskText(task))
                        .foregroundStyle(task.status == .completed ? Color.hmMuted : Color.hmText)
                }
            }
        } header: {
            heading(L.text("background.plan"))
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
                heading(runs.count > 1 ? L.format("background.run", BackgroundWorkText.dayTime(run.startedAt)) : L.text("background.process"))
                    .task(id: run.updatedAt) { await store.loadExecution(run.runId, in: subthreadId) }
            }
        }
    }

    private func runSteps(_ run: BackgroundWork.Run) -> some View {
        let steps = ProcessLine.steps(from: store.executions[run.runId] ?? [])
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
