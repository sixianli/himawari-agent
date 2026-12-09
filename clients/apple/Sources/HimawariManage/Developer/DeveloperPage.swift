import Charts
import HimawariDesign
import SwiftUI

struct DeveloperPage: View {
    let store: DeveloperStore
    let openWorkSettings: () -> Void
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
                Button(action: openWorkSettings) {
                    SettingsRow(icon: nil, title: M.workSettingsTitle, chevron: true)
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
        if overview.tasks.total.finished > 0 { quality }
        if overview.speed.firstText != nil || overview.speed.previousFirstText != nil { speed }
        if overview.cache.hitRate != nil || overview.cache.unreportedCalls > 0 || !overview.cache.misses.isEmpty { cache }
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

    private var quality: some View {
        let quality = overview.quality
        return Section {
            DeveloperLine(
                title: M.developerCostPerTask,
                value: quality.costPerCompletedTaskUsd.map(M.developerDollars) ?? M.developerNoData,
                detail: M.developerPrevious(quality.previousCostPerCompletedTaskUsd.map(M.developerDollars) ?? M.developerNoData))
            DeveloperLine(
                title: M.developerToolCallsPerTask,
                value: quality.toolCallsPerTask.map { M.developerCallsValue(median: $0.median, p95: $0.p95) } ?? M.developerNoData)
            DeveloperLine(
                title: M.developerOwnerStops,
                value: M.developerRate(quality.ownerStops.rate),
                detail: M.developerOfTasks(quality.ownerStops.stopped, quality.ownerStops.finished))
            DeveloperLine(
                title: M.developerMemoryUndo,
                value: M.developerRate(quality.memoryUndo.rate),
                detail: M.developerOfBatches(quality.memoryUndo.undone, quality.memoryUndo.batches))
        } header: {
            Text(M.developerQuality)
        } footer: {
            Text(M.developerQualityFooter)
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

    private var cache: some View {
        let cache = overview.cache
        return Section {
            DeveloperLine(
                title: M.developerCacheHitRate,
                value: M.developerRate(cache.hitRate),
                detail: M.developerPrevious(M.developerRate(cache.previousHitRate)),
                alert: cache.belowFloor(cache.hitRate))
            if cache.daily.contains(where: { $0.hitRate != nil }) {
                DeveloperCacheChart(cache: cache)
            }
            if cache.unreportedCalls > 0 {
                DeveloperLine(title: M.developerCacheUnreported, value: cache.unreportedCalls.formatted())
            }
            ForEach(cache.byRelease, id: \.release) { release in
                DeveloperLine(
                    title: M.developerReleaseName(release.release),
                    value: M.developerRate(release.hitRate),
                    detail: M.developerReleaseDetail(calls: release.calls, top: release.misses.first),
                    alert: release.dropped || cache.belowFloor(release.hitRate))
            }
            ForEach(cache.misses, id: \.cause) { miss in
                DeveloperLine(
                    title: M.developerCacheCause(miss.cause),
                    value: miss.count.formatted(),
                    detail: M.developerMissedTokens(miss.missedTokens))
            }
        } header: {
            Text(M.developerCache)
        } footer: {
            Text(M.developerCacheFooter(floor: cache.floor, drop: cache.drop))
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
    var alert = false

    var body: some View {
        LabeledContent {
            Text(value).monospacedDigit().foregroundStyle(alert ? Color.hmDanger : Color.hmMuted)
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

private struct DeveloperCacheChart: View {
    let cache: DeveloperOverview.Cache

    private var points: [DeveloperOverview.CacheDay] { cache.daily.filter { $0.hitRate != nil } }
    private var days: Set<String> { Set(points.map(\.date)) }

    var body: some View {
        Chart {
            ForEach(points, id: \.id) { day in
                LineMark(
                    x: .value(M.developerChartDay, String(day.date.suffix(5))),
                    y: .value(M.developerChartRate, day.hitRate ?? 0))
                    .foregroundStyle(by: .value(M.developerChartModel, day.model))
                PointMark(
                    x: .value(M.developerChartDay, String(day.date.suffix(5))),
                    y: .value(M.developerChartRate, day.hitRate ?? 0))
                    .foregroundStyle(by: .value(M.developerChartModel, day.model))
            }
            ForEach(cache.releases.filter { days.contains($0.date) }, id: \.startedAt) { release in
                RuleMark(x: .value(M.developerChartRelease, String(release.date.suffix(5))))
                    .foregroundStyle(Color.hmMuted)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    .annotation(position: .top, alignment: .leading) {
                        Text(M.developerReleaseName(release.release)).font(.caption2).foregroundStyle(Color.hmMuted)
                    }
            }
            RuleMark(y: .value(M.developerChartRate, cache.floor))
                .foregroundStyle(Color.hmDanger)
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 4]))
        }
        .chartYScale(domain: 0...1)
        .chartYAxis {
            AxisMarks(values: [0, 0.5, 1]) { value in
                AxisGridLine()
                AxisValueLabel {
                    if let rate = value.as(Double.self) { Text(rate.formatted(.percent.precision(.fractionLength(0)))) }
                }
            }
        }
        .frame(height: DesignTokens.Size.chartHeight)
        .accessibilityLabel(M.developerCache)
    }
}

extension DeveloperOverview.CacheDay {
    var id: String { "\(date)/\(key)" }
}
