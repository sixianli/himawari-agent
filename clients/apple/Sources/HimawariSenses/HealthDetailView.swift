import Charts
import HimawariCore
import HimawariDesign
import SwiftUI

struct HealthDetailView: View {
    let model: SensesModel
    @State private var endIsVisible = false
    @Environment(\.scenePhase) private var scenePhase

    private let item = SenseItem.health

    private struct ReadNeed: Equatable {
        let active: Bool
        let on: Bool
    }

    private struct EarlierNeed: Equatable {
        let visible: Bool
        let loaded: Int
        let busy: Bool
    }

    var body: some View {
        SenseList {
            Section { switchRow }
            if collecting {
                Section {
                    today
                } header: {
                    SenseListHeader(text: L.text("health.today"))
                }
                earlier
            }
            if let fallback = overview?.fallback, collecting || fallback.asOf != nil {
                Section {
                    NavigationLink {
                        HealthFallbackPage(model: model)
                    } label: {
                        HealthRow(title: L.text("health.copy"), value: copyState(fallback))
                    }
                    .accessibilityIdentifier("health.copy")
                } header: {
                    SenseListHeader(text: L.text("health.whenUnreadable"))
                }
            }
            if let overview, collecting || !overview.uses.isEmpty {
                Section {
                    used(overview.uses)
                } header: {
                    SenseListHeader(text: L.text("health.used"))
                }
            }
        }
        .healthPage(item.name)
        .refreshable { await reload() }
        .task(id: ReadNeed(active: scenePhase == .active, on: collecting)) {
            guard scenePhase == .active else { return }
            await model.readHealthOnPhone()
            await model.keepHealthLoaded()
        }
        .task(id: earlierNeed) {
            guard earlierNeed.visible, !earlierNeed.busy else { return }
            await model.readEarlierHealthOnPhone()
        }
    }

    private var earlierNeed: EarlierNeed {
        EarlierNeed(visible: endIsVisible, loaded: reading?.days.count ?? 0, busy: model.healthOnPhone.busy)
    }

    private func reload() async {
        if collecting { await model.readHealthOnPhone() } else { await model.loadHealth() }
    }

    private var collecting: Bool {
        let state = model.state(item)
        return state == .on || state == .serverPaused
    }

    private var overview: HealthOverviewSnapshot? {
        if case let .loaded(overview) = model.health { return overview }
        return nil
    }

    private var reading: HealthPhoneReading? { model.healthOnPhone.reading }

    private var switchRow: some View {
        Toggle(isOn: Binding(get: { collecting }, set: { on in Task { await model.setSwitch(item, on: on) } })) {
            VStack(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap) {
                Text(item.text("headline"))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                if let caption {
                    Text(caption)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        }
        .disabled(model.working == item)
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
    }

    private var caption: String? {
        guard collecting else { return nil }
        if let problem = model.healthOnPhone.problem {
            return L.text(problem == .locked ? "health.readLocked" : "health.readFailed")
        }
        return reading.map { L.format("health.readAt", HealthText.moment($0.readAt)) }
    }

    @ViewBuilder
    private var today: some View {
        if let today = reading?.days.first {
            if today.entries.isEmpty {
                PerceptionDeletionStatusRow(text: L.text("health.nothingToday"))
            }
            ForEach(today.entries) { entry in
                NavigationLink {
                    HealthKindPage(model: model, kind: entry.kind)
                } label: {
                    HealthRow(title: HealthText.name(entry.kind), detail: HealthText.when(entry), value: HealthText.value(entry))
                }
                .accessibilityIdentifier("health.kind.\(entry.kind)")
            }
        } else if model.healthOnPhone.problem != nil {
            PerceptionDeletionStatusRow(text: L.text("health.readAgain"))
        } else {
            loading
        }
    }

    @ViewBuilder
    private var earlier: some View {
        if let reading {
            let days = reading.days.dropFirst().filter { !$0.entries.isEmpty }
            if !days.isEmpty || reading.hasEarlier {
                Section {
                    ForEach(days) { day in
                        NavigationLink {
                            HealthDayPage(day: day)
                        } label: {
                            HealthRow(title: HealthText.day(day.day), detail: HealthText.summary(day))
                        }
                        .accessibilityIdentifier("health.day")
                    }
                    if reading.hasEarlier {
                        loading
                            .onAppear { endIsVisible = true }
                            .onDisappear { endIsVisible = false }
                    }
                } header: {
                    SenseListHeader(text: L.text("health.before"))
                }
            }
        }
    }

    private func copyState(_ fallback: HealthFallbackView) -> String {
        guard let asOf = fallback.asOf.flatMap({ HealthText.moment($0) }) else { return L.text("health.copyNone") }
        return L.format(collecting ? "health.copyAsOf" : "health.copyStopped", asOf)
    }

    @ViewBuilder
    private func used(_ uses: [PerceptionUseView]) -> some View {
        if uses.isEmpty {
            PerceptionDeletionStatusRow(text: L.text("health.usedNone"))
        }
        ForEach(uses) { use in
            if let open = model.roundOpener?(use) {
                Button(action: open) { usedLabel(use) }
                    .accessibilityIdentifier("health.used")
            } else {
                usedLabel(use)
                    .accessibilityIdentifier("health.used")
            }
        }
    }

    private func usedLabel(_ use: PerceptionUseView) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap) {
            Text(use.words.map { L.format("health.usedQuote", $0) } ?? L.text("health.usedNoWords"))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(use.words == nil ? Color.hmMuted : Color.hmText)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            if let at = HealthText.moment(use.usedAt) {
                Text(at)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var loading: some View {
        ProgressView()
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight)
    }
}

extension View {
    func healthPage(_ title: String) -> some View {
        himawariScreenBackground()
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
    }
}

struct HealthRow: View {
    let title: String
    var detail: String?
    var value: String?

    var body: some View {
        LabeledContent {
            if let value {
                Text(value)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                    .multilineTextAlignment(.trailing)
            }
        } label: {
            VStack(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap) {
                Text(title)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .accessibilityElement(children: .combine)
    }
}

struct HealthKindPage: View {
    let model: SensesModel
    let kind: String

    private var days: [HealthDay] { model.healthOnPhone.reading?.days ?? [] }
    private var latest: HealthEntry? { days.lazy.compactMap { $0.entry(kind) }.first }
    private var week: HealthWeek { HealthWeek(kind: kind, days: days) }

    var body: some View {
        SenseList {
            Section {
                if let latest { headline(latest) }
                if week.drawable {
                    HealthWeekChart(week: week)
                        .listRowSeparator(.hidden)
                        .padding(.vertical, DesignTokens.Senses.actionGap)
                }
            } footer: {
                if week.drawable {
                    Text(week.unit.isEmpty ? L.text("health.week") : L.format("health.weekUnit", week.unit)).foregroundStyle(Color.hmMuted)
                }
            }
            if !week.drawable {
                Section {
                    ForEach(week.bars.reversed().filter { $0.text != nil }) { bar in
                        HealthRow(title: HealthText.day(bar.day), value: bar.text)
                    }
                } header: {
                    SenseListHeader(text: L.text("health.week"))
                }
            }
        }
        .healthPage(HealthText.name(kind))
    }

    private func headline(_ entry: HealthEntry) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap) {
            Text(HealthText.value(entry))
                .hmType(DesignTokens.TypeScale.senseTitle)
                .foregroundStyle(Color.hmText)
            if let when = HealthText.when(entry) {
                Text(when)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .listRowSeparator(.hidden)
        .accessibilityElement(children: .combine)
    }
}

struct HealthWeekChart: View {
    let week: HealthWeek

    var body: some View {
        Chart(week.bars) { bar in
            BarMark(x: .value("day", bar.day), y: .value("value", bar.value ?? 0))
                .foregroundStyle(bar.day == week.bars.last?.day ? DesignTokens.Colors.chartMaterials.color : Color.hmSwitchOff)
                .cornerRadius(DesignTokens.Size.barRadius)
                .annotation(position: .top) {
                    if let text = bar.text {
                        Text(text)
                            .hmType(DesignTokens.TypeScale.caption)
                            .foregroundStyle(Color.hmMuted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.5)
                    }
                }
                .accessibilityLabel(HealthText.day(bar.day))
                .accessibilityValue(bar.text.map { "\($0) \(week.unit)" } ?? L.text("health.nothingRead"))
        }
        .chartXScale(domain: week.bars.map(\.day))
        .chartYAxis(.hidden)
        .chartXAxis {
            AxisMarks { value in
                AxisValueLabel {
                    if let day = value.as(String.self) {
                        Text(day == week.bars.last?.day ? L.text("health.todayShort") : HealthText.weekday(day))
                            .hmType(DesignTokens.TypeScale.caption)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .frame(height: DesignTokens.Size.barChartHeight)
        .accessibilityIdentifier("health.week")
    }
}

struct HealthDayPage: View {
    let day: HealthDay

    var body: some View {
        SenseList {
            Section {
                ForEach(day.entries) { entry in
                    HealthRow(title: HealthText.name(entry.kind), value: HealthText.value(entry))
                }
            }
        }
        .healthPage(HealthText.day(day.day))
    }
}

struct HealthFallbackPage: View {
    let model: SensesModel
    @State private var confirming = false
    @Environment(\.dismiss) private var dismiss

    private var fallback: HealthFallbackView? {
        if case let .loaded(overview) = model.health { return overview.fallback }
        return nil
    }

    var body: some View {
        SenseList {
            if let fallback {
                Section {
                    HealthRow(title: L.text("health.copyAsOfRow"), value: fallback.asOf.flatMap { HealthText.moment($0) } ?? L.text("health.copyNone"))
                    HealthRow(title: L.text("health.copyKeep"), value: L.format("health.copyKeepDays", fallback.keptDays))
                    HealthRow(title: L.text("health.copyWhat"), value: L.text("health.copyWhatValue"))
                } footer: {
                    if fallback.asOf == nil { Text(L.text("health.copyNote")).foregroundStyle(Color.hmMuted) }
                }
                if fallback.asOf != nil {
                    Section {
                        Button(L.text("health.copyDelete"), role: .destructive) { confirming = true }
                            .foregroundStyle(Color.hmDanger)
                            .disabled(model.working == .health)
                            .accessibilityIdentifier("health.copyDelete")
                    } footer: {
                        Text(L.text("health.copyNote")).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .healthPage(L.text("health.copy"))
        .confirmationDialog(L.text("health.copyDeleteTitle"), isPresented: $confirming, titleVisibility: .visible) {
            Button(L.text("detail.delete"), role: .destructive) { Task { if await model.deleteHealthFallback() { dismiss() } } }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.text("health.copyNote"))
        }
    }
}
