import Charts
import HimawariDesign
import SwiftUI

struct DeveloperPage: View {
    let store: DeveloperStore
    var route: DeveloperRoute = .home
    let open: (DeveloperRoute) -> Void
    var openWorkSettings: (() -> Void)? = nil
    var openStatus: (() -> Void)? = nil
    @State private var choosingRange = false

    var body: some View {
        SettingsPage(title: title, iconRows: false) {
            switch store.phase(route) {
            case .loading:
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            case .unsupported, .failed:
                ContentUnavailableView {
                    Label(M.developerUnavailable, systemImage: "exclamationmark.icloud")
                } actions: {
                    Button(M.tryAgain) { Task { await store.load(route) } }
                        .buttonStyle(.bordered)
                }
                .frame(minHeight: DesignTokens.Size.emptyMinHeight)
            case .loaded(let screen):
                DeveloperBlocks(blocks: screen.blocks, open: open)
            }
            if openStatus != nil || openWorkSettings != nil {
                Section {
                    if let openStatus {
                        Button(action: openStatus) {
                            SettingsRow(icon: nil, title: M.serverStatusTitle, chevron: true)
                        }
                        .buttonStyle(.pressable)
                    }
                    if let openWorkSettings {
                        Button(action: openWorkSettings) {
                            SettingsRow(icon: nil, title: M.workSettingsTitle, chevron: true)
                        }
                        .buttonStyle(.pressable)
                    }
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            DeveloperRangeBar(store: store, chooseCustom: { choosingRange = true })
        }
        .sheet(isPresented: $choosingRange) {
            DeveloperRangeSheet(store: store) { choosingRange = false }
        }
        .refreshable { await store.load(route) }
        .task(id: store.revision) { await store.load(route) }
    }

    private var title: String {
        if case .loaded(let screen) = store.phase(route) { return screen.title }
        return M.developerTitle
    }
}

struct DeveloperBlocks: View {
    let blocks: [DeveloperBlock]
    let open: (DeveloperRoute) -> Void

    private struct Group: Identifiable {
        let id: Int
        let header: String?
        let rows: [DeveloperRow]
    }

    private var groups: [Group] {
        var groups: [Group] = []
        var header: String?
        for (index, block) in blocks.enumerated() {
            switch block {
            case .section(let title):
                header = title
            case .card(let rows):
                groups.append(Group(id: index, header: header, rows: rows))
                header = nil
            case .unknown:
                continue
            }
        }
        return groups
    }

    var body: some View {
        ForEach(groups) { group in
            Section {
                ForEach(Array(group.rows.enumerated()), id: \.offset) { _, row in
                    if let route = row.open {
                        Button { open(route) } label: { DeveloperRowView(row: row, opens: true) }
                            .buttonStyle(.pressable)
                    } else {
                        DeveloperRowView(row: row, opens: false)
                    }
                }
            } header: {
                if let header = group.header { Text(header) }
            }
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
