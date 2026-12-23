import Charts
import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
#endif

struct DeveloperPage: View {
    let store: DeveloperStore
    var route: DeveloperRoute = .home
    var showsStatus = false
    var messageOpener: DeveloperMessageOpener? = nil
    @State private var choosingRange = false
    @State private var chosen: DeveloperRoute?

    @Environment(\.developerContextOpen) private var contextOpen

    private var current: DeveloperRoute { chosen ?? route }

    var body: some View {
        ScrollViewReader { proxy in
            page.task(id: openedContextAnchor) {
                guard let openedContextAnchor else { return }
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled else { return }
                proxy.scrollTo(openedContextAnchor, anchor: .top)
            }
        }
    }

    private var openedContextAnchor: String? {
        guard !contextOpen.isEmpty, case .loaded(let screen) = store.phase(current) else { return nil }
        for case .context(let context) in screen.blocks {
            if let part = context.parts.first(where: { contextOpen.contains($0.name) }) {
                return DeveloperContextRows.anchor(part.name)
            }
        }
        return nil
    }

    private var page: some View {
        SettingsPage(title: title) {
            switch store.phase(current) {
            case .loading:
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            case .unsupported, .failed:
                ContentUnavailableView {
                    Label(M.developerUnavailable, systemImage: "exclamationmark.icloud")
                } actions: {
                    Button(M.tryAgain) { Task { await store.load(current) } }
                        .buttonStyle(.bordered)
                }
                .frame(minHeight: DesignTokens.Size.emptyMinHeight)
            case .loaded(let screen):
                DeveloperBlocks(blocks: screen.blocks, select: { chosen = $0 }, messageOpener: messageOpener)
            }
            if showsStatus {
                Section {
                    NavigationLink(value: HerPage.Page.serverStatus) {
                        SettingsRow(icon: nil, title: M.serverStatusTitle)
                    }
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if showsRange {
                DeveloperRangeBar(store: store, chooseCustom: { choosingRange = true })
            }
        }
        .navigationDestination(isPresented: $choosingRange) {
            DeveloperRangePage(store: store) { choosingRange = false }
        }
        .refreshable { await store.load(current) }
        .task(id: Reload(revision: store.revision, route: current)) { await store.load(current) }
    }

    private var showsRange: Bool {
        if case .loaded(let screen) = store.phase(current) { return screen.range != nil }
        return false
    }

    private var title: String {
        if case .loaded(let screen) = store.phase(current) { return screen.title }
        return M.developerTitle
    }

    private struct Reload: Hashable {
        let revision: Int
        let route: DeveloperRoute
    }
}

public typealias DeveloperMessageOpener = (_ threadId: String, _ messageId: String) -> (() -> Void)?

struct DeveloperBlocks: View {
    let blocks: [DeveloperBlock]
    var select: (DeveloperRoute) -> Void = { _ in }
    var messageOpener: DeveloperMessageOpener? = nil
    @Environment(\.developerContextOpen) private var contextOpen

    enum Item {
        case row(DeveloperRow)
        case headline([DeveloperHeadline])
        case bars(DeveloperBars)
        case pair(DeveloperPair)
        case picker([DeveloperPickerOption])
        case scatter(DeveloperScatter)
        case stack(DeveloperStack)
        case timeline(DeveloperTimeline)
        case frame(DeveloperFrame)
        case text(DeveloperText)
        case ticks([DeveloperTick])
        case waterfall(DeveloperWaterfallRow)
        case context(DeveloperContext)
        case budget(DeveloperBudget)
    }

    struct Group: Identifiable {
        let id: Int
        let header: String?
        var items: [Item]
        var footer: String?
    }

    static func groups(_ blocks: [DeveloperBlock]) -> [Group] {
        var groups: [Group] = []
        var header: String?
        func start(_ index: Int, _ items: [Item]) {
            groups.append(Group(id: index, header: header, items: items, footer: nil))
            header = nil
        }
        func joins(_ fits: (Item) -> Bool) -> Int? {
            guard header == nil, let last = groups.indices.last, let item = groups[last].items.last, fits(item) else { return nil }
            return last
        }
        let afterHeadline = { (item: Item) in if case .headline = item { true } else { false } }
        let afterStack = { (item: Item) in if case .stack = item { true } else { false } }
        let afterLabel = { (item: Item) in if case .text(let text) = item { text.label != nil && text.style != "mono" } else { false } }
        let afterHead = { (item: Item) in afterStack(item) || afterLabel(item) }
        let afterLabeledMono = { (item: Item) in if case .text(let text) = item { text.label != nil && text.style == "mono" } else { false } }
        for (index, block) in blocks.enumerated() {
            switch block {
            case .section(let title):
                header = title
            case .card(let rows):
                if let last = joins(afterStack) {
                    groups[last].items += rows.map(Item.row)
                } else {
                    start(index, rows.map(Item.row))
                }
            case .headline(let items):
                start(index, [.headline(items)])
            case .bars(let bars):
                if let last = joins(afterHeadline) {
                    groups[last].items.append(.bars(bars))
                } else {
                    start(index, [.bars(bars)])
                }
            case .scatter(let scatter):
                if let last = joins(afterHeadline) {
                    groups[last].items.append(.scatter(scatter))
                } else {
                    start(index, [.scatter(scatter)])
                }
            case .stack(let stack):
                if let last = joins(afterLabel) {
                    groups[last].items.append(.stack(stack))
                } else {
                    start(index, [.stack(stack)])
                }
            case .timeline(let timeline):
                if let last = joins(afterHeadline) {
                    groups[last].items.append(.timeline(timeline))
                } else {
                    start(index, [.timeline(timeline)])
                }
            case .frames(let frames):
                start(index, frames.map(Item.frame))
            case .pairs(let pairs):
                if let last = joins(afterHead) {
                    groups[last].items += pairs.map(Item.pair)
                } else {
                    start(index, pairs.map(Item.pair))
                }
            case .picker(let options):
                start(index, [.picker(options)])
            case .text(let text):
                if text.style == "body", text.label == nil {
                    guard header == nil, let last = groups.indices.last, groups[last].footer == nil else { continue }
                    groups[last].footer = text.body
                } else if text.style != "mono", let last = joins(afterLabel) {
                    groups[last].items.append(.text(text))
                } else if text.style == "mono", text.label != nil, let last = joins(afterLabeledMono) {
                    groups[last].items.append(.text(text))
                } else {
                    start(index, [.text(text)])
                }
            case .waterfall(let waterfall):
                start(index, [.ticks(waterfall.ticks)] + waterfall.rows.map(Item.waterfall))
            case .context(let context):
                start(index, [.context(context)])
            case .budget(let budget):
                if let last = joins(afterHeadline) {
                    groups[last].items.append(.budget(budget))
                } else {
                    start(index, [.budget(budget)])
                }
            case .unknown:
                continue
            }
        }
        return groups
    }

    var body: some View {
        ForEach(Self.groups(blocks)) { group in
            Section {
                ForEach(Array(group.items.enumerated()), id: \.offset) { _, item in
                    itemView(item)
                }
            } header: {
                if let header = group.header { Text(header).foregroundStyle(Color.hmMuted) }
            } footer: {
                if let footer = group.footer { Text(footer).foregroundStyle(Color.hmMuted) }
            }
        }
    }

    @ViewBuilder
    private func itemView(_ item: Item) -> some View {
        switch item {
        case .row(let row):
            if let route = row.open {
                NavigationLink(value: HerPage.Page.developerScreen(route)) { DeveloperRowView(row: row, opens: false) }
                    .developerRowAccessibility(row)
            } else if let reveal = row.reveal, let opens = messageOpener?(reveal.threadId, reveal.messageId) {
                Button(action: opens) { DeveloperRowView(row: row, opens: true) }
                    .developerRowAccessibility(row)
                    .accessibilityIdentifier("developer.skippedMessage")
            } else {
                DeveloperRowView(row: row, opens: false)
            }
        case .headline(let items):
            DeveloperHeadlineView(items: items)
        case .bars(let bars):
            DeveloperBarsView(bars: bars)
        case .pair(let pair):
            LabeledContent(pair.key) {
                Text(pair.value).foregroundStyle(pair.valueTone.color)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Text(pair.key))
            .accessibilityValue(Text(pair.value))
        case .scatter(let scatter):
            DeveloperScatterView(scatter: scatter)
        case .stack(let stack):
            DeveloperStackView(stack: stack)
        case .text(let text):
            DeveloperTextView(text: text)
        case .ticks(let ticks):
            DeveloperTicksView(ticks: ticks)
        case .waterfall(let row):
            if let route = row.open {
                NavigationLink(value: HerPage.Page.developerScreen(route)) { DeveloperWaterfallRowView(row: row) }
            } else {
                DeveloperWaterfallRowView(row: row)
            }
        case .context(let context):
            DeveloperContextRows(context: context, opened: contextOpen)
        case .budget(let budget):
            DeveloperBudgetView(budget: budget)
        case .timeline(let timeline):
            DeveloperTimelineView(timeline: timeline)
        case .frame(let frame):
            DeveloperFrameView(frame: frame)
        case .picker(let options):
            SegmentPicker(
                selection: Binding(
                    get: { options.first(where: \.selected)?.open ?? options[0].open },
                    set: select),
                options: options.map { ($0.open, $0.label) })
        }
    }
}

struct DeveloperHeadlineView: View {
    let items: [DeveloperHeadline]

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: SL.rowGap) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: SL.rowGap) {
                            value(item)
                            label(item)
                        }
                        VStack(alignment: .leading, spacing: SL.rowTextGap) {
                            value(item)
                            label(item)
                        }
                    }
                    if let sub = item.sub {
                        Text(sub).font(.footnote).foregroundStyle(item.subTone.color)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(Text([item.label, item.sub].compactMap { $0 }.joined(separator: "，")))
                .accessibilityValue(Text(item.value))
            }
        }
    }

    private func value(_ item: DeveloperHeadline) -> some View {
        Text(item.value)
            .font(.largeTitle.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(item.valueTone.color)
    }

    private func label(_ item: DeveloperHeadline) -> some View {
        Text(item.label).font(.footnote).foregroundStyle(Color.hmMuted)
    }
}

struct DeveloperTimelineView: View {
    let timeline: DeveloperTimeline

    private var points: [(segment: Int, at: Date, value: Double)] {
        var segment = 0
        var result: [(segment: Int, at: Date, value: Double)] = []
        for point in timeline.points {
            if let value = point.v {
                result.append((segment, Date(millis: point.t), value))
            } else {
                segment += 1
            }
        }
        return result
    }

    private func yLabelAnchor(_ number: Double?) -> UnitPoint {
        if number == timeline.maximum { return .topTrailing }
        if number == timeline.minimum { return .bottomTrailing }
        return .trailing
    }

    private var spoken: String {
        let values = points.map(\.value)
        let range = M.developerTimelineRange(
            from: DeveloperFormat.stamp(timeline.from),
            to: DeveloperFormat.stamp(timeline.to))
        guard let latest = points.last, let low = values.min(), let high = values.max() else {
            return M.developerTimelineEmpty(range)
        }
        return M.developerTimelineSpoken(
            range: range,
            latest: DeveloperFormat.text(latest.value, timeline.format),
            low: DeveloperFormat.text(low, timeline.format),
            high: DeveloperFormat.text(high, timeline.format),
            target: timeline.target.map { DeveloperFormat.text($0, timeline.format) },
            red: values.filter(timeline.isRed).count)
    }

    private var targetColor: Color {
        if let target = timeline.target, target == timeline.redAbove || target == timeline.redBelow {
            return Color.hmDanger
        }
        return Color.hmText.opacity(DesignTokens.Opacity.chartThreshold)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            if timeline.title != nil || timeline.header != nil {
                HStack(alignment: .firstTextBaseline, spacing: SL.rowGap) {
                    if let title = timeline.title {
                        Text(title).font(.subheadline).foregroundStyle(Color.hmText)
                    }
                    Spacer(minLength: SL.rowGap)
                    if let header = timeline.header {
                        Text(header).font(.footnote).monospacedDigit().foregroundStyle(Color.hmMuted)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            chart
        }
    }

    private var chart: some View {
        Chart {
            ForEach(Array(timeline.deploys.enumerated()), id: \.offset) { _, deploy in
                RuleMark(x: .value("deploy", Date(millis: deploy))).foregroundStyle(Color.hmSeparator)
            }
            ForEach(Array(points.enumerated()), id: \.offset) { _, point in
                LineMark(
                    x: .value("t", point.at),
                    y: .value("v", point.value),
                    series: .value("segment", point.segment)
                )
                .foregroundStyle(Color.hmText.opacity(DesignTokens.Opacity.chartThreshold))
                if timeline.dots {
                    PointMark(x: .value("t", point.at), y: .value("v", point.value))
                        .symbolSize(DesignTokens.Size.scatterDot * DesignTokens.Size.scatterDot)
                        .foregroundStyle(timeline.isRed(point.value) ? Color.hmDanger : Color.hmText)
                }
            }
            if let target = timeline.target {
                RuleMark(y: .value("target", target))
                    .foregroundStyle(targetColor)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    .annotation(position: target > (timeline.minimum + timeline.maximum) / 2 ? .bottom : .top, alignment: .trailing) {
                        Text(DeveloperFormat.text(target, timeline.format))
                            .font(.caption2)
                            .monospacedDigit()
                            .foregroundStyle(targetColor)
                    }
            }
        }
        .chartXScale(domain: Date(millis: timeline.from)...Date(millis: max(timeline.to, timeline.from + 1)))
        .chartYScale(domain: timeline.minimum...max(timeline.maximum, timeline.minimum + 1))
        .chartYAxis {
            AxisMarks(position: .leading, values: [timeline.minimum, timeline.maximum]) { value in
                AxisGridLine()
                AxisValueLabel(anchor: yLabelAnchor(value.as(Double.self))) {
                    if let number = value.as(Double.self) { Text(DeveloperFormat.text(number, timeline.format)) }
                }
            }
        }
        .chartXAxis {
            AxisMarks(values: [Date(millis: timeline.from), Date(millis: timeline.to)]) { value in
                AxisValueLabel(anchor: value.index == 0 ? .topLeading : .topTrailing) {
                    if let date = value.as(Date.self) {
                        Text(DeveloperFormat.stamp(Int64(date.timeIntervalSince1970 * 1000)))
                    }
                }
            }
        }
        .frame(height: DesignTokens.Size.barChartHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(timeline.title ?? M.developerTimelineTitle))
        .accessibilityValue(Text(spoken))
        .accessibilityIdentifier("developer.timeline")
    }
}

struct DeveloperFrameView: View {
    let frame: DeveloperFrame

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(frame.name)
                .font(.subheadline.monospaced())
                .lineLimit(1)
                .truncationMode(.middle)
                .foregroundStyle(frame.own ? Color.hmText : Color.hmMuted)
            if let location = frame.location {
                Text(location).font(.footnote).foregroundStyle(Color.hmMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

struct DeveloperBarsView: View {
    let bars: DeveloperBars

    private func red(_ value: Double) -> Bool {
        guard let redFrom = bars.redFrom else { return false }
        return value >= redFrom
    }

    var body: some View {
        Chart {
            ForEach(Array(bars.bars.enumerated()), id: \.offset) { _, bar in
                BarMark(x: .value("day", bar.label), y: .value("value", bar.value))
                    .foregroundStyle(red(bar.value) ? Color.hmDanger : Color.hmSeparator)
                    .cornerRadius(DesignTokens.Size.barRadius)
                    .accessibilityLabel(bar.label)
                    .accessibilityValue(DeveloperFormat.text(bar.value, bars.format))
            }
        }
        .chartYScale(domain: 0...max(bars.maximum, 1))
        .chartYAxis {
            AxisMarks(position: .leading, values: [0, bars.maximum]) { value in
                AxisGridLine()
                AxisValueLabel {
                    if let number = value.as(Double.self) {
                        Text(DeveloperFormat.text(number, bars.format))
                    }
                }
            }
        }
        .chartXAxis {
            AxisMarks { _ in AxisValueLabel().font(.caption2) }
        }
        .frame(height: DesignTokens.Size.barChartHeight)
    }
}

enum DeveloperFormat {
    static func text(_ value: Double, _ format: String) -> String {
        switch format {
        case "percent": "\(Int((value * 100).rounded()))%"
        case "seconds": String(format: "%.1f", value / 1000)
        case "usd": String(format: "$%.2f", value / 1_000_000)
        case "tokens": M.developerTenThousands(Int((value / 10_000).rounded()))
        case "permille": "\(Int((value / 10).rounded()))%"
        case "bytes": ByteCountFormatter.string(fromByteCount: Int64(value.rounded()), countStyle: .memory)
        case "bytesPerSecond": M.developerPerSecond(ByteCountFormatter.string(fromByteCount: Int64(value.rounded()), countStyle: .memory))
        default: "\(Int(value.rounded()))"
        }
    }

    private static let stampFormat: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "M-dd HH:mm"
        return formatter
    }()

    static func stamp(_ millis: Int64) -> String {
        stampFormat.string(from: Date(millis: millis))
    }
}

extension Date {
    init(millis: Int64) {
        self.init(timeIntervalSince1970: TimeInterval(millis) / 1000)
    }
}

enum DeveloperSwatch {
    static func color(_ swatch: String) -> Color {
        switch swatch {
        case "model": Color.hmText
        case "tool": DesignTokens.Colors.chartTool.color
        case "prep": DesignTokens.Colors.chartPrep.color
        case "wait": DesignTokens.Colors.chartWait.color
        case "fail": Color.hmDanger
        case "tools": DesignTokens.Colors.chartTools.color
        case "system": DesignTokens.Colors.chartSystem.color
        case "summary": DesignTokens.Colors.chartSummary.color
        case "history": DesignTokens.Colors.chartHistory.color
        case "materials": DesignTokens.Colors.chartMaterials.color
        case "message": DesignTokens.Colors.chartMessage.color
        case "steps": DesignTokens.Colors.chartSteps.color
        default: Color.hmSeparator
        }
    }
}

struct DeveloperSegments: View {
    let segments: [DeveloperShare]
    let height: CGFloat

    var body: some View {
        let total = max(segments.reduce(0) { $0 + $1.share }, .leastNonzeroMagnitude)
        GeometryReader { box in
            HStack(spacing: 0) {
                ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                    DeveloperSwatch.color(segment.swatch)
                        .frame(width: box.size.width * segment.share / total)
                }
            }
        }
        .frame(height: height)
        .clipShape(Capsule())
        .accessibilityHidden(true)
    }
}

struct DeveloperStackView: View {
    let stack: DeveloperStack

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            if let head = stack.head {
                HStack {
                    Text(head.left)
                    Spacer()
                    if let right = head.right { Text(right) }
                }
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Color.hmText)
            }
            ForEach(Array(stack.bars.enumerated()), id: \.offset) { _, bar in
                DeveloperStackRow(bar: bar)
            }
            if !stack.legend.isEmpty {
                DeveloperLegendView(legend: stack.legend)
            }
            if let caption = stack.caption {
                Text(caption).font(.footnote).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct DeveloperLegendView: View {
    let legend: [DeveloperLegend]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: SL.rowGap) { entries }
            VStack(alignment: .leading, spacing: SL.rowTextGap) { entries }
        }
        .font(.footnote)
        .foregroundStyle(Color.hmMuted)
    }

    private var entries: some View {
        ForEach(Array(legend.enumerated()), id: \.offset) { _, entry in
            HStack(spacing: SL.rowTextGap) {
                RoundedRectangle(cornerRadius: DesignTokens.Size.barRadius)
                    .fill(DeveloperSwatch.color(entry.swatch))
                    .frame(width: DesignTokens.Size.swatchDot, height: DesignTokens.Size.swatchDot)
                    .accessibilityHidden(true)
                Text(entry.label).monospacedDigit()
            }
        }
    }
}

struct DeveloperTextView: View {
    let text: DeveloperText

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            if let label = text.label {
                Text(label).font(.footnote).foregroundStyle(Color.hmMuted)
            }
            if text.style == "mono" {
                Text(DeveloperTextView.marked(text))
                    .font(.footnote.monospaced())
                    .foregroundStyle(Color.hmText)
                    .textSelection(.enabled)
            } else {
                Text(text.body)
                    .foregroundStyle(Color.hmText)
                    .textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(text.label ?? text.body))
        .accessibilityValue(Text(text.label == nil ? "" : text.body))
    }
}

extension DeveloperTextView {
    static func marked(_ text: DeveloperText) -> AttributedString {
        var attributed = AttributedString(text.body)
        guard let mark = text.mark, mark.length > 0 else { return attributed }
        let scalars = attributed.unicodeScalars
        guard mark.start >= 0, mark.start + mark.length <= scalars.count else { return attributed }
        let lower = scalars.index(scalars.startIndex, offsetBy: mark.start)
        let upper = scalars.index(lower, offsetBy: mark.length)
        attributed[lower..<upper].foregroundColor = Color.hmDanger
        return attributed
    }
}

struct DeveloperBudgetView: View {
    let budget: DeveloperBudget

    private var capColor: Color { budget.capRed ? Color.hmDanger : Color.hmMuted }
    private var top: Double {
        let highest = ([budget.capMicros] + budget.actual.map(\.micros) + budget.forecast.map(\.micros)).max() ?? budget.capMicros
        return Double(highest) * DesignTokens.Size.budgetHeadroom
    }

    var body: some View {
        Chart {
            RuleMark(y: .value("cap", Double(budget.capMicros)))
                .foregroundStyle(capColor)
                .annotation(position: .top, alignment: .trailing) {
                    Text(M.developerMonthlyCap(DeveloperFormat.text(Double(budget.capMicros), "usd")))
                        .font(.caption2)
                        .foregroundStyle(capColor)
                }
            ForEach(budget.actual, id: \.day) { point in
                LineMark(x: .value("day", point.day), y: .value("spent", Double(point.micros)), series: .value("line", "actual"))
                    .foregroundStyle(Color.hmText)
            }
            ForEach(budget.forecast, id: \.day) { point in
                LineMark(x: .value("day", point.day), y: .value("spent", Double(point.micros)), series: .value("line", "forecast"))
                    .foregroundStyle(Color.hmText.opacity(DesignTokens.Opacity.chartThreshold))
                    .lineStyle(StrokeStyle(lineWidth: 2, dash: [5, 4]))
            }
            if let last = budget.actual.last {
                PointMark(x: .value("day", last.day), y: .value("spent", Double(last.micros)))
                    .foregroundStyle(Color.hmText)
            }
        }
        .chartXScale(domain: 0...max(budget.days, 1))
        .chartYScale(domain: 0...max(top, 1))
        .chartXAxis {
            AxisMarks(values: budget.labels.map(\.day)) { value in
                AxisValueLabel {
                    if let day = value.as(Int.self), let label = budget.labels.first(where: { $0.day == day }) {
                        Text(label.label)
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading) { value in
                AxisGridLine()
                AxisValueLabel {
                    if let number = value.as(Double.self) { Text(DeveloperFormat.text(number, "usd")) }
                }
            }
        }
        .frame(height: DesignTokens.Size.budgetChartHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(M.developerBudgetSpoken(
            spent: DeveloperFormat.text(Double(budget.actual.last?.micros ?? 0), "usd"),
            forecast: DeveloperFormat.text(Double(budget.forecast.last?.micros ?? 0), "usd"),
            cap: DeveloperFormat.text(Double(budget.capMicros), "usd")))
        .accessibilityIdentifier("developer.budget")
    }
}

struct DeveloperStackRow: View {
    let bar: DeveloperStackBar

    var body: some View {
        HStack(spacing: SL.rowGap) {
            if let label = bar.label {
                Text(label)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .frame(minWidth: DesignTokens.Size.stackLabelWidth, alignment: .leading)
                    .layoutPriority(1)
            }
            DeveloperBarLayout(scale: bar.scale, totalRoom: DesignTokens.Size.stackTotalWidth, gap: SL.rowGap) {
                DeveloperSegments(segments: bar.segments, height: DesignTokens.Size.segmentBar)
                if let total = bar.total {
                    Text(total)
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Color.hmMuted)
                        .fixedSize()
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(bar.spoken))
    }
}

struct DeveloperBarLayout: Layout {
    let scale: Double
    let totalRoom: CGFloat
    let gap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let total = subviews.count > 1 ? subviews[1].sizeThatFits(.unspecified) : .zero
        let barHeight = subviews.first?.sizeThatFits(.unspecified).height ?? 0
        let reserved = max(total.width, totalRoom) + gap
        return CGSize(width: proposal.width ?? reserved, height: max(barHeight, total.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let bar = subviews.first else { return }
        let total = subviews.count > 1 ? subviews[1].sizeThatFits(.unspecified) : .zero
        let room = max(0, bounds.width - max(total.width, totalRoom) - gap)
        let width = room * min(max(scale, 0), 1)
        let barHeight = bar.sizeThatFits(.unspecified).height
        bar.place(
            at: CGPoint(x: bounds.minX, y: bounds.midY - barHeight / 2),
            proposal: ProposedViewSize(width: width, height: barHeight)
        )
        if subviews.count > 1 {
            subviews[1].place(
                at: CGPoint(x: bounds.minX + width + gap, y: bounds.midY - total.height / 2),
                proposal: ProposedViewSize(total)
            )
        }
    }
}

struct DeveloperScatterView: View {
    let scatter: DeveloperScatter
    @State private var picked: Int64?

    private static let ticks: [Double] = [1, 3, 10, 30, 100, 300]
    private static let shown = 8
    private static let spanParts: Int64 = 24

    private var half: Int64 { (scatter.to - scatter.from) / Self.spanParts }
    private var top: Double { max(300, Double(scatter.points.map(\.ms).max() ?? 0) / 1000) }
    private var threshold: Double { Double(scatter.thresholdMs) / 1000 }

    private func inside(_ point: DeveloperScatterPoint) -> Bool {
        guard let picked else { return false }
        return abs(point.t - picked) <= half
    }

    private var hits: [DeveloperScatterPoint] {
        scatter.points.filter(inside).sorted { $0.ms > $1.ms }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            chart
            if let picked {
                summary(around: picked)
            } else {
                Text(M.developerScatterHint).font(.footnote).foregroundStyle(Color.hmMuted)
            }
        }
        if picked != nil {
            pickedRows
        }
    }

    private var chart: some View {
        Chart {
            ForEach(Array(scatter.deploys.enumerated()), id: \.offset) { _, deploy in
                RuleMark(x: .value("deploy", Date(millis: deploy))).foregroundStyle(Color.hmSeparator)
            }
            if let picked {
                RectangleMark(
                    xStart: .value("from", Date(millis: max(scatter.from, picked - half))),
                    xEnd: .value("to", Date(millis: min(scatter.to, picked + half))),
                    yStart: .value("low", 1.0),
                    yEnd: .value("high", top))
                    .foregroundStyle(DesignTokens.Colors.chartTool.color.opacity(DesignTokens.Opacity.chartPick))
            }
            RectangleMark(
                xStart: .value("from", Date(millis: scatter.from)),
                xEnd: .value("to", Date(millis: scatter.to)),
                yStart: .value("low", threshold),
                yEnd: .value("high", top))
                .foregroundStyle(Color.hmDanger.opacity(DesignTokens.Opacity.chartBand))
            ForEach(Array(scatter.points.enumerated()), id: \.offset) { _, point in
                let dim = picked != nil && !inside(point)
                PointMark(
                    x: .value("t", Date(millis: min(scatter.to, max(scatter.from, point.t)))),
                    y: .value("s", max(Double(point.ms) / 1000, 1)))
                    .symbolSize(dotArea(inside(point)))
                    .foregroundStyle(point.ms > scatter.thresholdMs ? Color.hmDanger : Color.hmText)
                    .opacity(dim ? DesignTokens.Opacity.chartDotDim : DesignTokens.Opacity.chartDot)
            }
            RuleMark(y: .value("threshold", threshold))
                .foregroundStyle(Color.hmText.opacity(DesignTokens.Opacity.chartThreshold))
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
        }
        .chartXScale(domain: Date(millis: scatter.from)...Date(millis: scatter.to))
        .chartYScale(domain: 1...top, type: .log)
        .chartYAxis {
            AxisMarks(position: .leading, values: Self.ticks.filter { $0 <= top }) { value in
                AxisValueLabel {
                    if let seconds = value.as(Double.self) { Text(M.developerSeconds(Int(seconds))) }
                }
            }
        }
        .chartXAxis {
            AxisMarks(values: [Date(millis: scatter.from), Date(millis: scatter.to)]) { value in
                AxisValueLabel(anchor: value.index == 0 ? .topLeading : .topTrailing) {
                    if let date = value.as(Date.self) {
                        Text(DeveloperFormat.stamp(Int64(date.timeIntervalSince1970 * 1000)))
                    }
                }
            }
        }
        .chartOverlay { proxy in
            GeometryReader { box in
                Rectangle()
                    .fill(Color.clear)
                    .contentShape(Rectangle())
                    .modifier(DeveloperChartPick { location in pick(location, proxy: proxy, box: box) })
            }
        }
        .frame(height: DesignTokens.Size.chartHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(M.developerScatterTitle))
        .accessibilityValue(Text(spoken))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: step(by: 2 * half)
            case .decrement: step(by: -2 * half)
            @unknown default: break
            }
        }
        .accessibilityIdentifier("developer.scatter")
    }

    private var spoken: String {
        if let picked { return span(around: picked) }
        return M.developerScatterSpoken(
            range: M.developerTimelineRange(from: DeveloperFormat.stamp(scatter.from), to: DeveloperFormat.stamp(scatter.to)),
            count: scatter.points.count,
            slow: scatter.points.filter { $0.ms > scatter.thresholdMs }.count,
            seconds: Int(threshold))
    }

    private func span(around picked: Int64) -> String {
        M.developerScatterSpan(
            from: DeveloperFormat.stamp(max(scatter.from, picked - half)),
            to: DeveloperFormat.stamp(min(scatter.to, picked + half)),
            count: hits.count)
    }

    private func step(by change: Int64) {
        let next = picked.map { $0 + change } ?? (change > 0 ? scatter.from + half : scatter.to - half)
        picked = min(scatter.to - half, max(scatter.from + half, next))
    }

    private func pick(_ location: CGPoint, proxy: ChartProxy, box: GeometryProxy) {
        guard let plot = proxy.plotFrame else { return }
        let x = location.x - box[plot].origin.x
        if let date: Date = proxy.value(atX: x) {
            let millis = Int64(date.timeIntervalSince1970 * 1000)
            picked = min(scatter.to, max(scatter.from, millis))
        }
    }

    private func dotArea(_ inside: Bool) -> CGFloat {
        let size = inside ? DesignTokens.Size.scatterDotPicked : DesignTokens.Size.scatterDot
        return size * size
    }

    @ViewBuilder
    private func summary(around picked: Int64) -> some View {
        let hits = hits
        HStack {
            Text(span(around: picked))
            Spacer()
            Button(M.developerScatterClear) { self.picked = nil }
                .buttonStyle(.pressable)
                .foregroundStyle(Color.hmMuted)
        }
        .font(.subheadline)
        if let lead = leadLine(hits) {
            Text(lead).font(.footnote).foregroundStyle(Color.hmMuted)
        }
        if hits.isEmpty {
            Text(M.developerScatterEmpty).font(.footnote).foregroundStyle(Color.hmMuted)
        }
    }

    @ViewBuilder
    private var pickedRows: some View {
        let hits = hits
        ForEach(Array(hits.prefix(Self.shown).enumerated()), id: \.offset) { _, point in
            if let route = point.row.open {
                NavigationLink(value: HerPage.Page.developerScreen(route)) { DeveloperPointRow(point: point) }
            } else {
                DeveloperPointRow(point: point)
            }
        }
        if hits.count > Self.shown {
            Text(M.developerScatterMore(hits.count - Self.shown)).font(.footnote).foregroundStyle(Color.hmMuted)
        }
    }

    private func leadLine(_ hits: [DeveloperScatterPoint]) -> String? {
        let slow = hits.filter { $0.ms > scatter.thresholdMs }
        guard !slow.isEmpty else { return nil }
        var counted: [(index: Int, label: String, count: Int)] = []
        for (index, entry) in scatter.legend.enumerated() {
            let count = slow.filter { $0.lead == entry.swatch }.count
            if count > 0 { counted.append((index: index, label: entry.label, count: count)) }
        }
        counted.sort { left, right in
            left.count == right.count ? left.index < right.index : left.count > right.count
        }
        let ranked: [(String, Int)] = counted.map { ($0.label, $0.count) }
        return M.developerScatterLead(seconds: Int(scatter.thresholdMs / 1000), count: slow.count, parts: ranked)
    }
}

struct DeveloperChartPick: ViewModifier {
    let moved: (CGPoint) -> Void

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .gesture(DeveloperChartTap(moved: moved))
            .gesture(DeveloperSidewaysPan(moved: moved))
        #else
        content.gesture(DragGesture(minimumDistance: 0).onChanged { moved($0.location) })
        #endif
    }
}

#if os(iOS)
struct DeveloperChartTap: UIGestureRecognizerRepresentable {
    let moved: (CGPoint) -> Void

    func makeUIGestureRecognizer(context: Context) -> UITapGestureRecognizer {
        UITapGestureRecognizer()
    }

    func handleUIGestureRecognizerAction(_ recognizer: UITapGestureRecognizer, context: Context) {
        guard recognizer.state == .ended else { return }
        moved(context.converter.localLocation)
    }
}

struct DeveloperSidewaysPan: UIGestureRecognizerRepresentable {
    let moved: (CGPoint) -> Void

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        guard recognizer.state == .began || recognizer.state == .changed else { return }
        moved(context.converter.localLocation)
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Sideways {
        Sideways()
    }

    final class Sideways: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y)
        }
    }
}
#endif

struct DeveloperPointRow: View {
    let point: DeveloperScatterPoint

    var body: some View {
        HStack(alignment: .top, spacing: SL.rowGap) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(point.row.title).font(.subheadline).foregroundStyle(point.row.titleTone.color)
                if let detail = point.row.detail {
                    Text(detail).font(.footnote).foregroundStyle(point.row.detailTone.color)
                }
                if !point.parts.isEmpty {
                    GeometryReader { box in
                        DeveloperSegments(segments: point.parts, height: DesignTokens.Size.segmentBarThin)
                            .frame(width: box.size.width * point.scale)
                    }
                    .frame(height: DesignTokens.Size.segmentBarThin)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let value = point.row.value {
                Text(value).monospacedDigit().foregroundStyle(point.row.valueTone.color)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct DeveloperRowView: View {
    let row: DeveloperRow
    let opens: Bool

    var body: some View {
        HStack(spacing: SL.rowGap) {
            if let swatch = row.swatch {
                Circle()
                    .fill(DeveloperSwatch.color(swatch))
                    .frame(width: DesignTokens.Size.swatchDot, height: DesignTokens.Size.swatchDot)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(row.title).foregroundStyle(row.titleTone.color)
                if let detail = row.detail {
                    Text(detail).font(.footnote).foregroundStyle(row.detailTone.color)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let spark = row.spark {
                DeveloperSparkView(spark: spark, tone: row.valueTone)
            }
            if let value = row.value {
                if let compare = row.compare {
                    Text("\(Text(value).foregroundStyle(row.valueTone.color)) \(Text(compare).foregroundStyle(Color.hmDanger))")
                        .monospacedDigit()
                } else {
                    Text(value).monospacedDigit().foregroundStyle(row.valueTone.color)
                }
            }
            if opens {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron).foregroundStyle(Color.hmMuted)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .developerRowAccessibility(row)
    }
}

extension View {
    func developerRowAccessibility(_ row: DeveloperRow) -> some View {
        accessibilityLabel(Text([row.title, row.detail].compactMap { $0 }.joined(separator: "，")))
            .accessibilityValue(Text([row.value, row.compare].compactMap { $0 }.joined(separator: " ")))
    }
}

struct DeveloperSparkView: View {
    let spark: DeveloperSpark
    let tone: DeveloperTone

    private struct Point: Identifiable {
        let id: Int
        let x: Double
        let y: Double
    }

    private var points: [Point] {
        let last = max(spark.values.count - 1, 1)
        return spark.values.enumerated().compactMap { index, value in
            value.map { Point(id: index, x: Double(index) / Double(last), y: $0) }
        }
    }

    var body: some View {
        Chart {
            ForEach(Array(spark.ticks.enumerated()), id: \.offset) { _, tick in
                RuleMark(x: .value("t", tick)).foregroundStyle(Color.hmSeparator)
            }
            if points.count >= 2 {
                ForEach(points) { point in
                    LineMark(x: .value("x", point.x), y: .value("y", point.y))
                        .foregroundStyle(tone == .red ? Color.hmDanger : Color.hmText)
                }
            }
        }
        .chartXScale(domain: 0...1)
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        .frame(width: DesignTokens.Size.sparkWidth, height: DesignTokens.Size.sparkHeight)
        .accessibilityHidden(true)
    }
}

struct DeveloperRangeBar: View {
    let store: DeveloperStore
    let chooseCustom: () -> Void

    var body: some View {
        VStack(spacing: SL.rowTextGap) {
            SegmentPicker(
                selection: Binding(
                    get: { store.preset },
                    set: { preset in
                        if preset == .custom { chooseCustom() } else { store.choose(preset) }
                    }),
                options: DeveloperPreset.allCases.map { ($0, M.developerPreset($0)) })
            if store.preset == .custom, let custom = store.custom {
                Text(M.developerRangeLine(from: custom.start, to: custom.end))
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .padding(.horizontal, DesignTokens.Size.pagePaddingX)
        .padding(.vertical, SL.rowTextGap)
        .background(Color.hmBackground)
        .accessibilityElement(children: .contain)
        .pinnedBar("developer.range")
    }
}

struct DeveloperRangePage: View {
    let store: DeveloperStore
    let close: () -> Void
    @State private var start = Date()
    @State private var end = Date()

    var body: some View {
        Form {
            DeveloperInstantField(title: M.developerRangeStart, date: $start)
            DeveloperInstantField(title: M.developerRangeEnd, date: $end)
        }
        .navigationTitle(M.developerRangeTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(M.ok) {
                    store.choose(from: start, to: end)
                    close()
                }
                .disabled(start >= end)
            }
        }
        .onAppear {
            let interval = store.custom ?? DateInterval(start: Date().addingTimeInterval(-86_400), end: Date())
            start = interval.start
            end = interval.end
        }
    }
}

struct DeveloperInstantField: View {
    let title: String
    @Binding var date: Date

    var body: some View {
        Section {
            DatePicker(title, selection: $date, displayedComponents: [.date, .hourAndMinute])
                .labelsHidden()
            Picker(M.developerRangeSecond, selection: Binding(
                get: { Calendar.current.component(.second, from: date) },
                set: { second in
                    let current = Calendar.current.component(.second, from: date)
                    date = date.addingTimeInterval(TimeInterval(second - current))
                }
            )) {
                ForEach(0..<60, id: \.self) { Text(String(format: "%02d", $0)).tag($0) }
            }
        } header: {
            Text(title).foregroundStyle(Color.hmMuted)
        }
    }
}

extension DeveloperTone {
    var color: Color {
        switch self {
        case .ink: Color.hmText
        case .sub: Color.hmMuted
        case .red: Color.hmDanger
        }
    }
}

struct DeveloperTicksView: View {
    let ticks: [DeveloperTick]

    var body: some View {
        HStack(spacing: SL.rowGap) {
            Color.clear.frame(width: DesignTokens.Size.waterfallName)
            GeometryReader { box in
                ForEach(Array(ticks.enumerated()), id: \.offset) { _, tick in
                    Text(tick.label)
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(Color.hmMuted)
                        .fixedSize()
                        .offset(x: box.size.width * tick.at)
                }
            }
            .frame(height: DesignTokens.Size.swatchDot * 2)
        }
        .accessibilityHidden(true)
    }
}

struct DeveloperHatch: View {
    let color: Color

    var body: some View {
        Canvas { context, size in
            let stripe = DesignTokens.Size.hatchStripe
            var path = Path()
            var x = -size.height
            while x < size.width {
                path.move(to: CGPoint(x: x, y: size.height))
                path.addLine(to: CGPoint(x: x + size.height, y: 0))
                x += stripe * 2
            }
            context.stroke(path, with: .color(color), lineWidth: stripe)
        }
    }
}

struct DeveloperWaterfallRowView: View {
    let row: DeveloperWaterfallRow

    var body: some View {
        HStack(spacing: SL.rowGap) {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(row.name).font(.subheadline).foregroundStyle(Color.hmText)
                if let sub = row.sub {
                    Text(sub).font(.caption).foregroundStyle(Color.hmMuted)
                }
            }
            .padding(.leading, DesignTokens.Size.swatchDot * CGFloat(row.depth))
            .frame(width: DesignTokens.Size.waterfallName, alignment: .leading)
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                GeometryReader { box in
                    ZStack(alignment: .leading) {
                        ForEach(Array(row.bars.enumerated()), id: \.offset) { _, bar in
                            Group {
                                if bar.hatched {
                                    DeveloperHatch(color: DeveloperSwatch.color(bar.swatch))
                                } else {
                                    DeveloperSwatch.color(bar.swatch)
                                }
                            }
                            .frame(width: max(box.size.width * bar.width, DesignTokens.Size.waterfallMark), height: DesignTokens.Size.waterfallBar)
                            .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Size.barRadius))
                            .offset(x: box.size.width * bar.left)
                        }
                        ForEach(Array(row.marks.enumerated()), id: \.offset) { _, mark in
                            Color.hmBackground
                                .opacity(DesignTokens.Opacity.waterfallMark)
                                .frame(width: DesignTokens.Size.waterfallMark, height: DesignTokens.Size.waterfallBar)
                                .offset(x: box.size.width * mark)
                        }
                    }
                }
                .frame(height: DesignTokens.Size.waterfallBar)
                if let label = row.label {
                    Text(label)
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minHeight: DesignTokens.Size.waterfallTrack)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text([row.name, row.sub, row.label].compactMap { $0 }.joined(separator: "，")))
    }
}

extension EnvironmentValues {
    @Entry var developerContextOpen: Set<String> = []
}

struct DeveloperContextRows: View {
    static func anchor(_ name: String) -> String { "developer.context.\(name)" }

    let context: DeveloperContext
    @State private var expanded: Set<Int>
    @State private var expandedItems: Set<String>

    init(context: DeveloperContext, opened: Set<String> = []) {
        self.context = context
        let parts = Array(context.parts.enumerated())
        _expanded = State(initialValue: Set(parts.filter { opened.contains($0.element.name) }.map(\.offset)))
        _expandedItems = State(initialValue: Set(parts.flatMap { index, part in
            part.items.enumerated().filter { opened.contains($0.element.name) }.map { "\(index).\($0.offset)" }
        }))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            HStack(alignment: .firstTextBaseline, spacing: SL.rowGap) {
                Text(context.used).font(.title2.weight(.semibold)).monospacedDigit().foregroundStyle(Color.hmText)
                Text(context.total).font(.footnote).monospacedDigit().foregroundStyle(Color.hmMuted)
            }
            GeometryReader { box in
                HStack(spacing: 0) {
                    ForEach(Array(context.parts.enumerated()), id: \.offset) { _, part in
                        DeveloperSwatch.color(part.swatch).frame(width: box.size.width * part.width)
                    }
                }
            }
            .frame(height: DesignTokens.Size.contextBar)
            .background(Color.hmSeparator)
            .clipShape(Capsule())
            .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
        ForEach(Array(context.parts.enumerated()), id: \.offset) { index, part in
            let row = DeveloperContextRow(
                swatch: part.swatch, name: part.name, count: part.count, mark: part.mark,
                tokens: part.tokens, share: part.share,
                chevron: .chevronDown, flipped: expanded.contains(index))
            Button {
                if expanded.contains(index) { expanded.remove(index) } else { expanded.insert(index) }
            } label: {
                row
            }
            .accessibilityLabel(Text(row.spokenName))
            .accessibilityValue(Text(row.spokenState))
            .id(Self.anchor(part.name))
            if expanded.contains(index) {
                if let facts = part.facts {
                    ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
                        LabeledContent(fact.key) {
                            Text(fact.value).monospacedDigit().foregroundStyle(Color.hmText)
                        }
                        .font(.footnote)
                    }
                }
                if let note = part.note {
                    Text(note).font(.footnote).foregroundStyle(Color.hmMuted)
                }
                ForEach(Array(part.items.enumerated()), id: \.offset) { itemIndex, item in
                    let key = "\(index).\(itemIndex)"
                    if item.items.isEmpty {
                        DeveloperContextItemRow(item: item, swatch: part.swatch, depth: 1)
                    } else {
                        let row = DeveloperContextRow(
                            swatch: nil, name: item.name, count: nil, note: item.note, mark: item.mark,
                            tokens: item.tokens, share: item.share,
                            chevron: .chevronDown, flipped: expandedItems.contains(key),
                            depth: 1, width: item.width, barSwatch: part.swatch)
                        Button {
                            if expandedItems.contains(key) { expandedItems.remove(key) } else { expandedItems.insert(key) }
                        } label: {
                            row
                        }
                        .accessibilityLabel(Text(row.spokenName))
                        .accessibilityValue(Text(row.spokenState))
                        if expandedItems.contains(key) {
                            ForEach(Array(item.items.enumerated()), id: \.offset) { _, child in
                                DeveloperContextItemRow(item: child, swatch: part.swatch, depth: 2)
                            }
                        }
                    }
                }
            }
        }
        DeveloperContextRow(
            swatch: "free", name: M.developerContextFree, count: nil, mark: nil,
            tokens: context.free.tokens, share: context.free.share, chevron: nil, flipped: false)
        ForEach(Array(context.lines.enumerated()), id: \.offset) { _, line in
            LabeledContent(line.key) {
                Text(line.value).monospacedDigit().foregroundStyle(Color.hmText)
            }
            .font(.footnote)
        }
    }
}

struct DeveloperContextItemRow: View {
    let item: DeveloperContextItem
    let swatch: String
    let depth: Int

    var body: some View {
        if let route = item.open {
            NavigationLink(value: HerPage.Page.developerScreen(route)) { row(chevron: nil) }
        } else {
            row(chevron: nil)
        }
    }

    private func row(chevron: IconName?) -> DeveloperContextRow {
        DeveloperContextRow(
            swatch: nil, name: item.name, count: nil, note: item.note, mark: item.mark,
            tokens: item.tokens, share: item.share, chevron: chevron, flipped: false,
            depth: depth, width: item.width, barSwatch: swatch)
    }
}

struct DeveloperContextRow: View {
    let swatch: String?
    let name: String
    let count: String?
    var note: String? = nil
    let mark: String?
    let tokens: String
    let share: String
    let chevron: IconName?
    let flipped: Bool
    var depth: Int = 0
    var width: Double? = nil
    var barSwatch: String? = nil

    var spokenName: String { M.spokenList([name, count, note]) }
    var spokenNumbers: String {
        M.spokenList([mark.map(M.developerContextMark), M.developerContextTokens(tokens), M.developerContextShare(share)])
    }
    var spokenState: String { M.spokenList([spokenNumbers, flipped ? M.developerExpanded : M.developerCollapsed]) }

    var body: some View {
        HStack(spacing: SL.rowGap) {
            if let swatch {
                if swatch == "free" {
                    RoundedRectangle(cornerRadius: DesignTokens.Size.barRadius)
                        .strokeBorder(Color.hmSeparator)
                        .frame(width: DesignTokens.Size.swatchDot, height: DesignTokens.Size.swatchDot)
                        .accessibilityHidden(true)
                } else {
                    RoundedRectangle(cornerRadius: DesignTokens.Size.barRadius)
                        .fill(DeveloperSwatch.color(swatch))
                        .frame(width: DesignTokens.Size.swatchDot, height: DesignTokens.Size.swatchDot)
                        .accessibilityHidden(true)
                }
            }
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                if let count {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: SL.rowTextGap) { title(count) }
                        VStack(alignment: .leading, spacing: SL.rowTextGap) { title(count) }
                    }
                } else {
                    Text(name).foregroundStyle(Color.hmText)
                }
                if let note {
                    Text(note).font(.footnote).foregroundStyle(Color.hmMuted)
                }
                if let width, width > 0, let barSwatch {
                    GeometryReader { box in
                        Capsule()
                            .fill(DeveloperSwatch.color(barSwatch))
                            .frame(width: max(DesignTokens.Size.contextItemBar, box.size.width * width))
                    }
                    .frame(height: DesignTokens.Size.contextItemBar)
                    .accessibilityHidden(true)
                }
            }
            .padding(.leading, swatch == nil ? CGFloat(max(depth, 1)) * (DesignTokens.Size.swatchDot + SL.rowGap) : 0)
            .frame(maxWidth: .infinity, alignment: .leading)
            if let mark {
                Text(M.developerContextMark(mark))
                    .font(.footnote)
                    .fontWeight(mark == "full" ? .semibold : .regular)
                    .foregroundStyle(mark == "full" ? Color.hmText : Color.hmMuted)
            }
            Text(tokens).monospacedDigit().foregroundStyle(Color.hmText)
            Text(share).font(.footnote).monospacedDigit().foregroundStyle(Color.hmMuted)
            if let chevron {
                Icon(chevron, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
                    .rotationEffect(flipped ? .degrees(180) : .zero)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(spokenName))
        .accessibilityValue(Text(spokenNumbers))
    }

    @ViewBuilder private func title(_ count: String) -> some View {
        Text(name).foregroundStyle(Color.hmText)
        Text(count).font(.footnote).foregroundStyle(Color.hmMuted)
    }
}
