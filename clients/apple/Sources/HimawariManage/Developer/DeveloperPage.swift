import Charts
import HimawariDesign
import SwiftUI

struct DeveloperPage: View {
    let store: DeveloperStore
    let openStatus: () -> Void

    var body: some View {
        SettingsPage(title: M.developerTitle, iconRows: false) {
            switch store.phase {
            case .loading:
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            case .unsupported, .failed:
                ContentUnavailableView {
                    Label(M.developerUnavailable, systemImage: "exclamationmark.icloud")
                } actions: {
                    Button(M.tryAgain) { Task { await store.load() } }
                        .buttonStyle(.bordered)
                }
                .frame(minHeight: DesignTokens.Size.emptyMinHeight)
            case .loaded(let overview):
                DeveloperOverviewSections(overview: overview, choose: { days in
                    Task { await store.choose(periodDays: days) }
                })
            }
            Section {
                Button(action: openStatus) {
                    SettingsRow(icon: nil, title: M.serverStatusTitle, chevron: true)
                }
                .buttonStyle(.pressable)
            } header: {
                Text(M.developerStatus)
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
    }
}

struct DeveloperOverviewSections: View {
    let overview: DeveloperOverview
    let choose: (Int) -> Void

    var body: some View {
        if overview.periodChoices.count > 1 {
            Section {
                SegmentPicker(
                    selection: Binding(get: { overview.periodDays }, set: choose),
                    options: overview.periodChoices.map { ($0, M.developerPeriod($0)) })
            }
        }
        tasks
        if overview.speed.firstText != nil || overview.speed.previousFirstText != nil { speed }
        people
        if overview.approvalTotal > 0 { approvals }
        if !overview.models.isEmpty { models }
        if !overview.tools.isEmpty { tools }
        if !overview.actions.byTool.isEmpty { actions }
        if overview.proposalTotal > 0 { proposals }
        if overview.conditionTaskTotal > 0 { conditionTasks }
        memory
    }

    private var tasks: some View {
        let total = overview.tasks.total
        let previous = overview.tasks.previousTotal
        return Section {
            DeveloperLine(title: M.developerTaskCount, value: total.finished.formatted(), detail: M.developerPrevious(previous.finished.formatted()))
            DeveloperLine(
                title: M.developerSuccessRate,
                value: M.developerRate(overview.tasks.successRate),
                detail: M.developerPrevious(M.developerRate(overview.tasks.previousSuccessRate)))
            if total.open > 0 {
                DeveloperLine(title: M.developerOpen, value: total.open.formatted())
            }
            DeveloperLine(title: M.developerStuck, value: overview.tasks.stuck.formatted())
            if let durations = overview.tasks.completedDurationMs {
                DeveloperLine(title: M.developerDurations, value: M.developerDurationsValue(median: durations.median, p95: durations.p95))
            }
            ForEach(overview.tasks.bySource, id: \.source) { source in
                DeveloperLine(
                    title: M.developerSource(source.source),
                    value: M.developerSourceValue(finished: source.finished, completed: source.completed))
            }
            if overview.tasks.daily.contains(where: { $0.finished > 0 }) {
                DeveloperTaskChart(days: overview.tasks.daily)
            }
        } header: {
            Text(M.developerTasks)
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if overview.tasks.truncated { Text(M.developerTruncated) }
                Text(M.developerTasksFooter)
            }
        }
    }

    private var speed: some View {
        Section {
            DeveloperLine(
                title: M.developerFirstText,
                value: overview.speed.firstText.map { M.developerDurationsValue(median: $0.median, p95: $0.p95) } ?? M.developerNoData,
                detail: M.developerPrevious(
                    overview.speed.previousFirstText.map { M.developerDuration(milliseconds: $0.median) } ?? M.developerNoData))
            if let firstText = overview.speed.firstText {
                DeveloperLine(title: M.developerFirstTextCount, value: firstText.count.formatted())
            }
        } header: {
            Text(M.developerSpeed)
        } footer: {
            Text(M.developerSpeedFooter)
        }
    }

    private var tools: some View {
        Section {
            ForEach(overview.tools, id: \.tool) { tool in
                DeveloperLine(
                    title: tool.tool,
                    value: tool.calls.formatted(),
                    detail: M.developerToolDetail(
                        failed: tool.failed,
                        notDispatched: tool.notDispatched,
                        unresolved: tool.unresolved,
                        medianMs: tool.duration?.median))
            }
        } header: {
            Text(M.developerTools)
        } footer: {
            Text(M.developerToolsFooter)
        }
    }

    private var people: some View {
        Section {
            DeveloperLine(title: M.developerOwners, value: overview.ownerCount.formatted())
            DeveloperLine(
                title: M.developerActiveOwners,
                value: overview.activeOwnerCount.formatted(),
                detail: M.developerPrevious(overview.previousActiveOwnerCount.formatted()))
        } header: {
            Text(M.developerPeople)
        } footer: {
            Text(M.developerPeopleFooter)
        }
    }

    private var approvals: some View {
        Section {
            DeveloperLine(title: M.developerApprovalCount, value: overview.approvalTotal.formatted())
            DeveloperLine(title: M.developerApprovalRate, value: M.developerRate(overview.approvals.approvalRate))
            if let median = overview.approvals.medianResponseMs {
                DeveloperLine(title: M.developerApprovalResponse, value: M.developerDuration(milliseconds: median))
            }
            ForEach(overview.approvals.byStatus, id: \.name) { row in
                DeveloperLine(title: M.developerApprovalStatus(row.name), value: row.count.formatted())
            }
        } header: {
            Text(M.developerApprovals)
        } footer: {
            Text(M.developerApprovalsFooter)
        }
    }

    private var models: some View {
        Section {
            if let spend = overview.estimatedCostUsd {
                DeveloperLine(title: M.developerSpend, value: M.developerDollars(spend))
            }
            ForEach(overview.models, id: \.key) { model in
                DeveloperLine(
                    title: model.model,
                    value: model.estimatedCostUsd.map(M.developerDollars) ?? M.developerUnpriced,
                    detail: M.developerModelDetail(
                        calls: model.calls, input: model.inputTokens, output: model.outputTokens, cacheHit: model.cacheHitRate))
            }
        } header: {
            Text(M.developerModels)
        } footer: {
            Text(M.developerModelsFooter)
        }
    }

    private var actions: some View {
        Section {
            ForEach(overview.actions.byTool, id: \.tool) { tool in
                DeveloperLine(
                    title: tool.tool,
                    value: tool.total.formatted(),
                    detail: tool.byState.map { "\(M.developerActionState($0.name)) \($0.count)" }.joined(separator: " · "))
            }
        } header: {
            Text(M.developerActions)
        } footer: {
            Text(M.developerActionsFooter)
        }
    }

    private var proposals: some View {
        Section {
            ForEach(overview.proposals.byOutcome, id: \.name) { row in
                DeveloperLine(title: row.name, value: row.count.formatted())
            }
            ForEach(overview.proposals.byRating, id: \.name) { row in
                DeveloperLine(title: row.name, value: row.count.formatted())
            }
        } header: {
            Text(M.developerProposals)
        }
    }

    private var conditionTasks: some View {
        Section {
            ForEach(overview.conditionTasks.byStatus, id: \.name) { row in
                DeveloperLine(title: row.name, value: row.count.formatted())
            }
            DeveloperLine(title: M.developerConditionMet, value: overview.conditionTasks.metCount.formatted())
        } header: {
            Text(M.developerConditionTasks)
        } footer: {
            Text(M.developerConditionFooter)
        }
    }

    private var memory: some View {
        Section {
            DeveloperLine(title: M.developerActiveMemories, value: overview.memory.active.formatted())
            ForEach(overview.memory.changes, id: \.name) { change in
                DeveloperLine(title: M.developerMemoryChange(change.name), value: change.count.formatted())
            }
            DeveloperLine(title: M.developerMemoryRetired, value: overview.memory.retired.formatted())
            ForEach(Array(overview.memory.batches.enumerated()), id: \.offset) { _, batch in
                DeveloperLine(
                    title: M.developerBatchTitle(kind: batch.kind, undone: batch.undone),
                    value: batch.status,
                    detail: M.developerBatchValue(count: batch.count, created: batch.created, updated: batch.updated, trashed: batch.trashed))
            }
        } header: {
            Text(M.developerMemory)
        } footer: {
            Text(M.developerMemoryFooter)
        }
    }
}

private struct DeveloperLine: View {
    let title: String
    let value: String
    var detail: String? = nil

    var body: some View {
        LabeledContent {
            Text(value).monospacedDigit().foregroundStyle(Color.hmMuted)
        } label: {
            Text(title)
            if let detail, !detail.isEmpty {
                Text(detail).foregroundStyle(Color.hmMuted)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct DeveloperTaskChart: View {
    let days: [DeveloperOverview.DayTotals]

    private struct Bar: Identifiable {
        let id: String
        let day: String
        let kind: String
        let count: Int
    }

    private var bars: [Bar] {
        days.flatMap { day in
            [
                Bar(id: "\(day.date)-completed", day: day.date, kind: M.developerChartCompleted, count: day.completed),
                Bar(id: "\(day.date)-failed", day: day.date, kind: M.developerChartFailed, count: day.failed),
                Bar(id: "\(day.date)-cancelled", day: day.date, kind: M.developerChartCancelled, count: day.cancelled),
            ]
        }
    }

    var body: some View {
        Chart(bars) { bar in
            BarMark(
                x: .value(M.developerChartDay, String(bar.day.suffix(5))),
                y: .value(M.developerChartCount, bar.count))
                .foregroundStyle(by: .value(M.developerTasks, bar.kind))
        }
        .chartForegroundStyleScale([
            M.developerChartCompleted: Color.hmText,
            M.developerChartFailed: Color.hmDanger,
            M.developerChartCancelled: Color.hmMuted,
        ])
        .frame(height: DesignTokens.Size.chartHeight)
    }
}
