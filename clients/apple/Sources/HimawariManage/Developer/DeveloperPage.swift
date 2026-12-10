import Charts
import HimawariDesign
import SwiftUI

struct DeveloperPage: View {
    let store: DeveloperStore
    var route: DeveloperRoute = .home
    let open: (DeveloperRoute) -> Void
    var openStatus: (() -> Void)? = nil
    @State private var choosingRange = false
    @State private var chosen: DeveloperRoute?

    private var current: DeveloperRoute { chosen ?? route }

    var body: some View {
        SettingsPage(title: title, iconRows: false) {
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
                DeveloperBlocks(blocks: screen.blocks, open: open, select: { chosen = $0 })
            }
            if let openStatus {
                Section {
                    Button(action: openStatus) {
                        SettingsRow(icon: nil, title: M.serverStatusTitle, chevron: true)
                    }
                    .buttonStyle(.pressable)
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            DeveloperRangeBar(store: store, chooseCustom: { choosingRange = true })
        }
        .sheet(isPresented: $choosingRange) {
            DeveloperRangeSheet(store: store) { choosingRange = false }
        }
        .refreshable { await store.load(current) }
        .task(id: Reload(revision: store.revision, route: current)) { await store.load(current) }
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

struct DeveloperBlocks: View {
    let blocks: [DeveloperBlock]
    let open: (DeveloperRoute) -> Void
    var select: (DeveloperRoute) -> Void = { _ in }

    enum Item {
        case row(DeveloperRow)
        case headline([DeveloperHeadline])
        case bars(DeveloperBars)
        case pair(DeveloperPair)
        case picker([DeveloperPickerOption])
    }

    struct Group: Identifiable {
        let id: Int
        let header: String?
        var items: [Item]
    }

    static func groups(_ blocks: [DeveloperBlock]) -> [Group] {
        var groups: [Group] = []
        var header: String?
        func start(_ index: Int, _ items: [Item]) {
            groups.append(Group(id: index, header: header, items: items))
            header = nil
        }
        for (index, block) in blocks.enumerated() {
            switch block {
            case .section(let title):
                header = title
            case .card(let rows):
                start(index, rows.map(Item.row))
            case .headline(let items):
                start(index, [.headline(items)])
            case .bars(let bars):
                if header == nil, let last = groups.indices.last, case .headline = groups[last].items.last {
                    groups[last].items.append(.bars(bars))
                } else {
                    start(index, [.bars(bars)])
                }
            case .pairs(let pairs):
                start(index, pairs.map(Item.pair))
            case .picker(let options):
                start(index, [.picker(options)])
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
                if let header = group.header { Text(header) }
            }
        }
    }

    @ViewBuilder
    private func itemView(_ item: Item) -> some View {
        switch item {
        case .row(let row):
            if let route = row.open {
                Button { open(route) } label: { DeveloperRowView(row: row, opens: true) }
                    .buttonStyle(.pressable)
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
                    HStack(alignment: .firstTextBaseline, spacing: SL.rowGap) {
                        Text(item.value)
                            .font(.largeTitle.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(item.valueTone.color)
                        Text(item.label).font(.footnote).foregroundStyle(Color.hmMuted)
                    }
                    if let sub = item.sub {
                        Text(sub).font(.footnote).foregroundStyle(item.subTone.color)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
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
        default: "\(Int(value.rounded()))"
        }
    }
}

struct DeveloperRowView: View {
    let row: DeveloperRow
    let opens: Bool

    var body: some View {
        HStack(spacing: SL.rowGap) {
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
                Text(value).monospacedDigit().foregroundStyle(row.valueTone.color)
            }
            if opens {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron).foregroundStyle(Color.hmMuted)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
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
    }
}

struct DeveloperRangeSheet: View {
    let store: DeveloperStore
    let close: () -> Void
    @State private var start = Date()
    @State private var end = Date()

    var body: some View {
        NavigationStack {
            Form {
                DeveloperInstantField(title: M.developerRangeStart, date: $start)
                DeveloperInstantField(title: M.developerRangeEnd, date: $end)
            }
            .navigationTitle(M.developerRangeTitle)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(M.cancel, action: close) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.ok) {
                        store.choose(from: start, to: end)
                        close()
                    }
                    .disabled(start >= end)
                }
            }
        }
        .presentationDetents([.medium])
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
        Section(title) {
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
