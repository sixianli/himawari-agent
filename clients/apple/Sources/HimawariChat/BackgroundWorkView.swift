import HimawariCore
import HimawariDesign
import SwiftUI

struct BackgroundWorkCapsule: View {
    let work: BackgroundWork
    let open: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var doing: String? {
        guard let now = work.workingNow, now.doingIcon != nil else { return nil }
        return now.currentDoing ?? BackgroundWorkText.name(now)
    }

    private var title: String { doing ?? L.format("background.capsule", work.openMatterCount) }

    private var andMore: String? {
        doing != nil && work.openMatterCount > 1 ? L.format("background.capsule.andMore", work.openMatterCount) : nil
    }

    private var over: String? {
        work.overBudgetCount > 0 ? L.format("background.capsule.over", work.overBudgetCount) : nil
    }

    private var spoken: String {
        [[title, andMore].compactMap { $0 }.joined(separator: " "), over].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Button(action: open) {
            HStack(spacing: DesignTokens.Avatar.backgroundPillGap) {
                icon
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
    }

    @ViewBuilder
    private var icon: some View {
        if let icon = work.workingNow?.doingIcon {
            Icon(ProcessRowView.icon(icon), size: DesignTokens.IconSize.chevron)
                .foregroundStyle(Color.hmText)
                .symbolEffect(.pulse, options: .repeat(.continuous), isActive: !reduceMotion)
        } else if work.isWorking {
            Icon(.working, size: DesignTokens.IconSize.chevron)
                .foregroundStyle(Color.hmText)
                .symbolEffect(.variableColor.iterative.dimInactiveLayers.nonReversing, options: .repeat(.continuous), isActive: !reduceMotion)
        }
    }

    @ViewBuilder
    private var words: some View {
        Text(title)
            .foregroundStyle(Color.hmText)
            .lineLimit(1)
        if let andMore {
            Text(andMore)
                .foregroundStyle(Color.hmMuted)
                .fixedSize()
        }
        if let over {
            Text("·")
                .foregroundStyle(Color.hmMuted)
            overBudget(over)
        }
    }

    private var stackedWords: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
            if let andMore {
                Text(andMore)
                    .foregroundStyle(Color.hmMuted)
            }
            if let over {
                HStack(spacing: DesignTokens.Avatar.backgroundPillGap) { overBudget(over) }
            }
        }
        .multilineTextAlignment(.leading)
    }

    @ViewBuilder
    private func overBudget(_ words: String) -> some View {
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

public struct BackgroundWorkSheet: View {
    let store: ChatStore
    let threadId: String?
    let now: () -> Date
    let close: () -> Void
    @Environment(\.calendar) private var calendar
    @Environment(\.chatStopBackground) private var stopBackground
    @State private var stopFailed = false

    public init(store: ChatStore, threadId: String? = nil, now: @escaping () -> Date = { Date() }, close: @escaping () -> Void) {
        self.store = store
        self.threadId = threadId
        self.now = now
        self.close = close
    }

    public var body: some View {
        NavigationStack {
            GroupedPage(L.text("background.title")) {
                ForEach(matters) { matter in
                    Section {
                        MatterRow(matter: matter)
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                if matter.isOpen, let threadId, stopBackground != nil {
                                    stopButton { stop(threadId, matter: matter.matter) }
                                }
                            }
                        ForEach(matter.subthreads) { subthread in
                            NavigationLink(value: SubthreadRoute(matter: matter.matter, subthreadId: subthread.subthreadId)) {
                                SubthreadRow(subthread: subthread, icon: icon(for: subthread))
                                    .padding(.leading, CGFloat(matter.depth(of: subthread)) * DesignTokens.Chat.backgroundLayerIndent)
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                if subthread.status == .open, stopBackground != nil {
                                    stopButton { stop(subthread.subthreadId, matter: nil) }
                                }
                            }
                            .task(id: subthread.runsNewestFirst.first?.runId) {
                                guard let run = subthread.runsNewestFirst.first else { return }
                                await store.loadExecution(run.runId, in: subthread.subthreadId)
                            }
                        }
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

    private var matters: [BackgroundWork.Matter] {
        store.backgroundWork?.visibleMatters(now: now(), calendar: calendar) ?? []
    }

    private func stopButton(_ action: @escaping () -> Void) -> some View {
        Button(role: .destructive, action: action) {
            Label(L.text("background.stop"), systemImage: "stop.circle")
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
        else { return .point }
        return ProcessRowView.icon(step.icon)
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
                if let starter = BackgroundWorkText.starter(subthread) {
                    Text(starter)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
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

struct BackgroundSection<Content: View>: View {
    let title: String?
    @ViewBuilder let content: () -> Content

    var body: some View {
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
}

public struct SubthreadPage: View {
    let store: ChatStore
    let subthreadId: String
    let work: BackgroundWork?
    @Environment(\.chatStopBackground) private var stopBackground
    @State private var exchangesOpen: Bool
    @State private var openedExchange: Int?
    @State private var stopping = false
    @State private var stopFailed = false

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
                    if let own = subthread.own { origin(own) }
                    if subthread.onlineComputer == true { OnlineComputerRecord(store: store, subthread: subthread) }
                    if !subthread.tasks.isEmpty { plan(subthread) }
                    if let outcome = subthread.outcome { result(outcome) }
                    if let progress = subthread.progress, !progress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        latest(progress, at: subthread.progressAt)
                    }
                    if !subthread.runs.isEmpty { process(subthread) }
                    if !subthread.exchanges.isEmpty, subthread.onlineComputer != true { exchanges(subthread) }
                    if work == nil, subthread.own != nil, subthread.status == .open, let stopBackground {
                        stopRow(stopBackground)
                    }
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
        .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .principal) {
                if let subthread {
                    VStack(spacing: 0) {
                        Text(BackgroundWorkText.place(subthread))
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

    private func noted(_ title: String, _ note: String?) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(title)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
            if let note {
                Text(note)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, DesignTokens.Chat.backgroundStepPaddingY)
    }

    private func origin(_ own: BackgroundWork.Subthread.OwnIdea) -> some View {
        BackgroundSection(title: nil) {
            noted(L.text("background.startedBy.himawari"), own.basis.map { L.format("background.own.basis", $0) })
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("subthread.origin")
    }

    private func result(_ outcome: OwnWorkOutcome) -> some View {
        BackgroundSection(title: L.text("background.own.result")) {
            switch outcome {
            case .told: noted(L.text("background.own.told"), nil)
            case let .keptQuiet(reason): noted(L.text("background.own.keptQuiet"), reason)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("subthread.outcome")
    }

    private func stopRow(_ stop: @escaping @MainActor @Sendable (_ threadId: String, _ matter: String?) async throws -> Void) -> some View {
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
            Text(L.text("background.stop"))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmDanger)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .disabled(stopping)
        .accessibilityIdentifier("subthread.stop")
    }

    private func plan(_ subthread: BackgroundWork.Subthread) -> some View {
        BackgroundSection(title: L.text("background.plan")) {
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
        BackgroundSection(title: L.text("background.latest")) {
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
        return BackgroundSection(title: L.text("background.process")) {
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
        let steps = ProcessLine.steps(from: store.executions[run.runId] ?? [])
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
        return BackgroundSection(title: nil) {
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
