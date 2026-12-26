import Charts
import HimawariDesign
import SwiftUI

struct DeveloperVerdictView: View {
    let verdict: DeveloperVerdict
    @Environment(\.dynamicTypeSize) private var typeSize

    private var layout: AnyLayout {
        typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SL.rowTextGap))
            : AnyLayout(HStackLayout(alignment: .top, spacing: SL.rowGap))
    }

    private var icon: IconName {
        switch verdict.judgement {
        case .good: .circleCheck
        case .bad: .alertCircle
        case .unsure: .infoCircle
        }
    }

    private var tint: Color {
        switch verdict.judgement {
        case .good: DesignTokens.Colors.success.color
        case .bad: Color.hmDanger
        case .unsure: Color.hmMuted
        }
    }

    var body: some View {
        layout {
            RowIcon(icon, statusColor: tint)
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(verdict.title).font(.headline).foregroundStyle(Color.hmText)
                if let detail = verdict.detail {
                    Text(detail).font(.footnote).foregroundStyle(Color.hmMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text([M.developerJudgement(verdict.judgement), verdict.title, verdict.detail].compactMap { $0 }.joined(separator: "，")))
        .accessibilityIdentifier("developer.verdict.\(verdict.judgement.rawValue)")
    }
}

struct DeveloperTilesView: View {
    let tiles: [DeveloperTile]
    let push: (DeveloperRoute) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    private var rows: [[DeveloperTile]] {
        stride(from: 0, to: tiles.count, by: perRow).map { Array(tiles[$0..<min($0 + perRow, tiles.count)]) }
    }

    private var perRow: Int { typeSize.isAccessibilitySize ? 1 : 2 }

    var body: some View {
        VStack(spacing: DeveloperLayout.tileGap) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(alignment: .top, spacing: DeveloperLayout.tileGap) {
                    ForEach(Array(row.enumerated()), id: \.offset) { _, tile in
                        Button { push(tile.open) } label: { DeveloperTileView(tile: tile) }
                            .buttonStyle(DeveloperTileStyle())
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(Text(tile.title))
                            .accessibilityValue(Text([[tile.value, tile.suffix].compactMap { $0 }.joined(separator: " "), tile.caption].compactMap { $0 }.joined(separator: "，")))
                            .accessibilityAddTraits(.isButton)
                            .accessibilityIdentifier("developer.tile.\(tile.open.screen)")
                    }
                    ForEach(row.count..<perRow, id: \.self) { _ in
                        Color.clear.frame(maxWidth: .infinity)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .outsideRowCard()
    }
}

struct DeveloperTileStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: DeveloperLayout.tileRadius, style: .continuous)
        configuration.label
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color.hmPageCard)
            .overlay(configuration.isPressed ? Color.hmFill : Color.clear)
            .clipShape(shape)
            .contentShape(shape)
    }
}

struct DeveloperTileView: View {
    let tile: DeveloperTile

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            HStack(spacing: SL.rowTextGap) {
                Text(tile.title)
                Spacer(minLength: 0)
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
            }
            .font(.footnote)
            .foregroundStyle(Color.hmMuted)
            HStack(alignment: .firstTextBaseline, spacing: DesignTokens.Size.textGap) {
                Text(tile.value)
                    .font(.title2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(tile.valueTone.color)
                if let suffix = tile.suffix {
                    Text(suffix).font(.subheadline).monospacedDigit().foregroundStyle(Color.hmMuted)
                }
            }
            if let chart = tile.chart {
                DeveloperTileChartView(chart: chart)
            }
            if let caption = tile.caption {
                Text(caption)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(DeveloperLayout.tilePadding)
    }
}

struct DeveloperTileChartView: View {
    let chart: DeveloperTileChart

    private var points: [(index: Int, value: Double)] {
        chart.values.enumerated().compactMap { index, value in value.map { (index, $0) } }
    }

    private var color: Color { DeveloperSwatch.color(chart.swatch) }

    var body: some View {
        Chart {
            if let target = chart.target {
                RuleMark(y: .value("target", target))
                    .foregroundStyle(Color.hmMuted)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
            }
            ForEach(points, id: \.index) { point in
                if chart.style == "columns" {
                    BarMark(x: .value("x", String(point.index)), y: .value("y", point.value), width: .ratio(DeveloperLayout.columnWidth))
                        .cornerRadius(DesignTokens.Size.barRadius)
                        .foregroundStyle(color)
                        .opacity(point.index < chart.earlier ? DeveloperLayout.faded : 1)
                } else {
                    LineMark(x: .value("x", String(point.index)), y: .value("y", point.value))
                        .foregroundStyle(color)
                        .lineStyle(StrokeStyle(lineWidth: DeveloperLayout.lineWidth, lineCap: .round, lineJoin: .round))
                }
            }
            if chart.style != "columns", let last = points.last {
                PointMark(x: .value("x", String(last.index)), y: .value("y", last.value))
                    .symbolSize(DeveloperLayout.dotSide * DeveloperLayout.dotSide)
                    .foregroundStyle(color)
            }
        }
        .chartXScale(domain: chart.values.indices.map(String.init))
        .chartYScale(domain: chart.minimum...max(chart.maximum, chart.minimum.nextUp))
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        .frame(height: DeveloperLayout.tileSparkHeight)
        .accessibilityHidden(true)
    }
}

struct DeveloperColumnsView: View {
    let columns: DeveloperColumns
    let choose: (DeveloperRoute) -> Void
    @State private var heard: Int?

    private var spokenIndex: Int? {
        if let heard, columns.columns.indices.contains(heard) { return heard }
        return columns.columns.firstIndex(where: \.selected) ?? columns.columns.indices.last
    }

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowGap) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    title
                    Spacer()
                    hint
                }
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    title
                    hint
                }
            }
            chart
            if !columns.legend.isEmpty {
                DeveloperLegendView(legend: columns.legend)
            }
        }
    }

    private var title: some View {
        Text(columns.title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.hmText)
    }

    @ViewBuilder
    private var hint: some View {
        if let hint = columns.hint {
            Text(hint).font(.footnote).foregroundStyle(Color.hmMuted)
        }
    }

    private var slots: [String] { columns.columns.indices.map(String.init) }
    private var labelledSlots: [String] { columns.columns.indices.filter { columns.columns[$0].label != nil }.map(String.init) }
    private var labels: [String] { columns.columns.compactMap(\.label) }
    private var top: Double { columns.maximum > 0 ? columns.maximum : 1 }

    @ChartContentBuilder
    private func bars(_ column: DeveloperColumn, slot: String) -> some ChartContent {
        ForEach(Array(column.segments.enumerated()), id: \.offset) { _, segment in
            bar(segment, slot: slot, opacity: column.faded ? DeveloperLayout.faded : 1)
        }
    }

    private func bar(_ segment: DeveloperColumnSegment, slot: String, opacity: Double) -> some ChartContent {
        BarMark(x: .value("x", slot), y: .value("y", segment.value), width: .ratio(DeveloperLayout.columnWidth))
            .foregroundStyle(DeveloperSwatch.color(segment.swatch))
            .opacity(opacity)
            .cornerRadius(DesignTokens.Size.barRadius)
    }

    @ViewBuilder
    private func slotLabel(_ slot: String?) -> some View {
        if let index = slot.flatMap(Int.init), columns.columns.indices.contains(index), let label = columns.columns[index].label {
            Text(label)
                .fixedSize()
                .fontWeight(columns.columns[index].selected ? .semibold : .regular)
                .foregroundStyle(columns.columns[index].selected ? Color.hmText : Color.hmMuted)
        }
    }

    private var plot: some View {
        Chart {
            ForEach(Array(columns.columns.enumerated()), id: \.offset) { index, column in
                bars(column, slot: String(index))
            }
        }
        .chartXScale(domain: slots)
        .chartYScale(domain: 0...top)
        .chartYAxis {
            AxisMarks(position: .leading, values: [0, columns.maximum]) { value in
                AxisGridLine()
                AxisValueLabel {
                    if let number = value.as(Double.self) { Text(DeveloperFormat.text(number, columns.format)) }
                }
            }
        }
        .chartLegend(.hidden)
        .chartOverlay { proxy in
            GeometryReader { box in
                Rectangle()
                    .fill(Color.clear)
                    .contentShape(Rectangle())
                    .gesture(SpatialTapGesture().onEnded { tap in choose(at: tap.location, proxy: proxy, box: box) })
            }
        }
    }

    private var chart: some View {
        plot
            .modifier(DeveloperChartHeight(height: DeveloperLayout.columnsChartHeight))
            .modifier(DeveloperChartSpan(from: labels.first ?? "", to: labels.last ?? "") {
                AxisMarks(values: labelledSlots) { value in
                    AxisValueLabel { slotLabel(value.as(String.self)) }
                }
            })
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text([columns.title, columns.hint].compactMap { $0 }.joined(separator: "，")))
            .accessibilityValue(Text(spokenIndex.map { columns.columns[$0].spoken } ?? ""))
            .accessibilityAdjustableAction { step($0) }
            .accessibilityIdentifier("developer.columns")
    }

    private func step(_ direction: AccessibilityAdjustmentDirection) {
        guard let index = spokenIndex else { return }
        let next = direction == .increment ? index + 1 : index - 1
        guard columns.columns.indices.contains(next) else { return }
        heard = next
        if let open = columns.columns[next].open { choose(open) }
    }

    private func choose(at location: CGPoint, proxy: ChartProxy, box: GeometryProxy) {
        guard let plot = proxy.plotFrame,
              let slot = proxy.value(atX: location.x - box[plot].origin.x, as: String.self).flatMap(Int.init),
              columns.columns.indices.contains(slot),
              let open = columns.columns[slot].open else { return }
        heard = nil
        choose(open)
    }
}

struct DeveloperShareBar: View {
    let bar: DeveloperShare

    var body: some View {
        GeometryReader { box in
            UnevenRoundedRectangle(bottomTrailingRadius: DeveloperLayout.shareBarRadius, topTrailingRadius: DeveloperLayout.shareBarRadius)
                .fill(DeveloperSwatch.color(bar.swatch))
                .frame(width: max(DeveloperLayout.shareBarMinimum, box.size.width * min(max(bar.share, 0), 1)))
        }
        .frame(height: DeveloperLayout.shareBarHeight)
        .padding(.top, DeveloperLayout.shareBarTop)
        .accessibilityHidden(true)
    }
}

struct DeveloperScatterView: View {
    let scatter: DeveloperScatter
    @State private var picked: Int?

    private static let ticks: [Double] = [1, 10, 100]
    private static let floor = 1.0

    private var top: Double { max(Self.ticks[2] * 2, seconds(scatter.points.map(\.ms).max() ?? 0)) }
    private var threshold: Double { seconds(scatter.thresholdMs) }
    private var slow: Int { scatter.points.count { $0.ms > scatter.thresholdMs } }

    private func seconds(_ ms: Int64) -> Double { Double(ms) / 1000 }
    private func when(_ point: DeveloperScatterPoint) -> Date { Date(millis: min(scatter.to, max(scatter.from, point.t))) }
    private func height(_ point: DeveloperScatterPoint) -> Double { max(seconds(point.ms), Self.floor) }

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowGap) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    title
                    Spacer()
                    hint
                }
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    title
                    hint
                }
            }
            chart
            DeveloperLegendView(legend: scatter.legend, dots: true)
        }
        if let picked, scatter.points.indices.contains(picked) {
            pickedRow(scatter.points[picked].row)
        }
    }

    private var title: some View {
        Text(M.developerScatterTitle).font(.subheadline.weight(.semibold)).foregroundStyle(Color.hmText)
    }

    private var hint: some View {
        Text(M.developerScatterHint).font(.footnote).foregroundStyle(Color.hmMuted)
    }

    @ViewBuilder
    private func pickedRow(_ row: DeveloperRow) -> some View {
        if let route = row.open {
            NavigationLink(value: HerPage.Page.developerScreen(route)) { DeveloperRowView(row: row, opens: false) }
                .developerRowAccessibility(row)
                .accessibilityIdentifier("developer.scatter.picked")
        } else {
            DeveloperRowView(row: row, opens: false)
                .accessibilityIdentifier("developer.scatter.picked")
        }
    }

    private var span: ClosedRange<Date> {
        Date(millis: scatter.from)...Date(millis: max(scatter.to, scatter.from + 1))
    }

    private func mark(_ point: DeveloperScatterPoint, picked: Bool) -> some ChartContent {
        PointMark(x: .value("t", when(point)), y: .value("s", height(point)))
            .symbol { dot(point, picked: picked) }
    }

    private var plot: some View {
        Chart {
            ForEach(Array(scatter.deploys.enumerated()), id: \.offset) { _, deploy in
                RuleMark(x: .value("deploy", Date(millis: deploy))).foregroundStyle(Color.hmSeparator)
            }
            RuleMark(y: .value("threshold", threshold))
                .foregroundStyle(Color.hmMuted)
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
            ForEach(Array(scatter.points.enumerated()), id: \.offset) { index, point in
                mark(point, picked: index == picked)
            }
        }
        .chartXScale(domain: span)
        .chartYScale(domain: Self.floor...top, type: .log)
        .chartYAxis {
            AxisMarks(position: .leading, values: Self.ticks) { value in
                AxisGridLine()
                AxisValueLabel {
                    if let seconds = value.as(Double.self) { Text(M.developerSeconds(Int(seconds))) }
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
    }

    private var chart: some View {
        plot
            .modifier(DeveloperChartHeight(height: DeveloperLayout.scatterChartHeight))
            .modifier(DeveloperChartSpan(from: DeveloperFormat.stamp(scatter.from), to: DeveloperFormat.stamp(scatter.to)) {
                AxisMarks(values: [Date(millis: scatter.from), Date(millis: scatter.to)]) { value in
                    AxisValueLabel(anchor: value.index == 0 ? .topLeading : .topTrailing) {
                        if let date = value.as(Date.self) {
                            Text(DeveloperFormat.stamp(Int64(date.timeIntervalSince1970 * 1000)))
                        }
                    }
                }
            })
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(M.developerScatterTitle))
            .accessibilityValue(Text(spoken))
            .accessibilityAdjustableAction { step($0) }
            .accessibilityIdentifier("developer.scatter")
    }

    private func step(_ direction: AccessibilityAdjustmentDirection) {
        guard !scatter.points.isEmpty else { return }
        let forward = direction == .increment
        let next = (picked ?? (forward ? -1 : scatter.points.count)) + (forward ? 1 : -1)
        if scatter.points.indices.contains(next) { picked = next }
    }

    private var spoken: String {
        if let picked, scatter.points.indices.contains(picked) {
            let row = scatter.points[picked].row
            return [row.title, row.detail].compactMap { $0 }.joined(separator: "，")
        }
        return M.developerScatterSpoken(
            range: M.developerTimelineRange(from: DeveloperFormat.stamp(scatter.from), to: DeveloperFormat.stamp(scatter.to)),
            count: scatter.points.count,
            slow: slow,
            seconds: Int(threshold))
    }

    private func dot(_ point: DeveloperScatterPoint, picked: Bool) -> some View {
        let color = point.ms > scatter.thresholdMs ? Color.hmDanger : Color.hmText
        let side = picked ? DeveloperLayout.dotPickedSide : DeveloperLayout.dotSide
        return Circle()
            .fill(point.usedTools ? Color.hmPageCard : color)
            .strokeBorder(point.usedTools ? color : Color.hmPageCard, lineWidth: DeveloperLayout.dotStroke)
            .frame(width: side, height: side)
    }

    private func pick(_ location: CGPoint, proxy: ChartProxy, box: GeometryProxy) {
        guard let plot = proxy.plotFrame else { return }
        let origin = box[plot].origin
        let places = scatter.points.map { point -> CGPoint? in
            guard let x = proxy.position(forX: when(point)), let y = proxy.position(forY: height(point)) else { return nil }
            return CGPoint(x: x, y: y)
        }
        picked = DeveloperNearest.index(
            of: CGPoint(x: location.x - origin.x, y: location.y - origin.y),
            among: places,
            within: DeveloperLayout.dotReach)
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
