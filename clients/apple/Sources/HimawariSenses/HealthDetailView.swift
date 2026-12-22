import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

struct HealthDetailView: View {
    let model: SensesModel
    let back: () -> Void
    @State private var confirming = false
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    private let item = SenseItem.health

    var body: some View {
        SenseSheet(title: item.name, back: back) {
            ScrollView {
                VStack(alignment: .leading, spacing: DesignTokens.Senses.listGap) {
                    switchCard
                    if collecting, let missing = overview?.sleepMissingDays { missingSleep(missing) }
                    if collecting || !(overview?.days.isEmpty ?? true) { knownSection }
                    if let overview, collecting || !overview.uses.isEmpty { usedSection(overview.uses) }
                    keepSection
                    if model.canDelete { deleteLink }
                }
                .padding(.bottom, DesignTokens.Size.sheetPaddingBottom)
            }
            .scrollIndicators(.hidden)
            .refreshable { await model.loadHealth() }
        }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await model.keepHealthLoaded()
        }
        .confirmationDialog(L.text("health.deleteTitle"), isPresented: $confirming, titleVisibility: .visible) {
            Button(L.text("detail.delete"), role: .destructive) { Task { await model.deleteAll(item) } }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.text("health.deleteBody"))
        }
    }

    private var collecting: Bool {
        let state = model.state(item)
        return state == .on || state == .serverPaused
    }

    private var overview: HealthOverviewSnapshot? {
        if case let .loaded(overview) = model.health { return overview }
        return nil
    }

    private var switchCard: some View {
        ServerSwitch(isOn: collecting) { on in
            await model.setSwitch(item, on: on)
        } label: {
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
        .himawariCard(padding: EdgeInsets(top: 0, leading: DesignTokens.Size.cardPaddingX, bottom: 0, trailing: DesignTokens.Size.cardPaddingX))
    }

    private var caption: String? {
        if model.state(item) == .serverPaused { return L.text("state.paused") }
        guard collecting, let latest = overview?.latestDay else { return nil }
        return L.format("health.latestRead", HealthText.day(latest))
    }

    private func missingSleep(_ days: Int) -> some View {
        GroupedSection {
            VStack(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap) {
                Text(L.format("health.sleepMissing", days))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                Text(L.text("health.sleepMissingDetail"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight, alignment: .leading)
            RowSeparator()
            Button(action: openSystemSettings) {
                Text(L.text("health.openSettings"))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight, alignment: .leading)
            }
        }
    }

    @ViewBuilder
    private var knownSection: some View {
        GroupedSection(Text(L.text("health.known"))) {
            switch model.health {
            case .failed:
                note(L.text("detail.loadFailed"))
            case let .loaded(overview) where overview.days.isEmpty:
                note(L.text("detail.nothingYet"))
            case let .loaded(overview):
                ForEach(Array(overview.days.enumerated()), id: \.element.id) { index, day in
                    if index > 0 { RowSeparator() }
                    NavigationLink {
                        HealthDayPage(day: day)
                    } label: {
                        SenseValueRow(title: HealthText.line(day), value: "", showsChevron: true)
                    }
                    .buttonStyle(.pressable)
                }
            case .loading, nil:
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight)
            }
        }
    }

    private func usedSection(_ uses: [PerceptionUseView]) -> some View {
        GroupedSection(Text(L.text("health.used"))) {
            if uses.isEmpty {
                note(L.text("health.usedNone"))
            } else {
                ForEach(Array(uses.enumerated()), id: \.element.id) { index, use in
                    if index > 0 { RowSeparator() }
                    usedRow(use)
                }
            }
        }
    }

    @ViewBuilder
    private func usedRow(_ use: PerceptionUseView) -> some View {
        if let open = model.roundOpener?(use) {
            Button(action: open) { usedLabel(use, opens: true) }
                .buttonStyle(.pressable)
                .accessibilityIdentifier("health.used")
        } else {
            usedLabel(use, opens: false)
                .accessibilityIdentifier("health.used")
        }
    }

    private func usedLabel(_ use: PerceptionUseView, opens: Bool) -> some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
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
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var keepSection: some View {
        GroupedSection(Text(L.text("detail.keepSection"))) {
            SenseValueRow(title: L.text("health.summaryRow"), value: L.text("intro.keepUntilDeleted"), showsChevron: false)
        }
    }

    private var deleteLink: some View {
        Button(role: .destructive) { confirming = true } label: {
            Text(L.text("health.deleteAll"))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmDanger)
                .frame(minHeight: DesignTokens.Size.minTapTarget)
                .padding(.horizontal, DesignTokens.Senses.footnotePaddingX)
        }
        .disabled(model.working == item)
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight, alignment: .leading)
    }

    private func openSystemSettings() {
        #if canImport(UIKit)
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        #endif
    }
}

struct HealthDayPage: View {
    let day: HealthDayView
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SenseSheet(title: HealthText.day(day.day), back: { dismiss() }) {
            ScrollView {
                VStack(alignment: .leading, spacing: DesignTokens.Senses.listGap) {
                    if day.asleepMinutes != nil {
                        GroupedSection(Text(L.text("health.sleep"))) {
                            rows([
                                (L.text("health.bedAt"), day.bedAt.flatMap(HealthText.time)),
                                (L.text("health.wakeAt"), day.wakeAt.flatMap(HealthText.time)),
                                (L.text("health.asleep"), day.asleepMinutes.map { SenseLines.duration(Double($0) * 60) }),
                            ])
                        }
                    }
                    if day.steps != nil || day.restingHeartRate != nil {
                        GroupedSection(Text(L.text("health.activity"))) {
                            rows([
                                (L.text("health.steps"), day.steps.map { $0.formatted() }),
                                (L.text("health.resting"), day.restingHeartRate.map { L.format("health.restingValue", $0.formatted()) }),
                            ])
                        }
                    }
                    if !day.workouts.isEmpty {
                        GroupedSection(Text(L.text("health.workouts"))) {
                            rows(day.workouts.map { workout in
                                (workout.startAt.flatMap(HealthText.time) ?? L.text("health.workouts"), SenseLines.duration(workout.minutes * 60))
                            })
                        }
                    }
                }
                .padding(.bottom, DesignTokens.Size.sheetPaddingBottom)
            }
            .scrollIndicators(.hidden)
        }
    }

    @ViewBuilder
    private func rows(_ pairs: [(String, String?)]) -> some View {
        let shown = pairs.compactMap { title, value in value.map { (title, $0) } }
        ForEach(Array(shown.enumerated()), id: \.offset) { index, pair in
            if index > 0 { RowSeparator() }
            SenseValueRow(title: pair.0, value: pair.1, showsChevron: false)
        }
    }
}

enum HealthText {
    static func day(_ day: String) -> String {
        guard let date = PerceptionTime.noon(day) else { return day }
        return date.formatted(.dateTime.month().day().weekday())
    }

    static func moment(_ value: String) -> String? {
        PerceptionTime.parse(value).map { $0.formatted(.dateTime.month().day().hour().minute()) }
    }

    static func time(_ value: String) -> String? {
        PerceptionTime.parse(value).map(SenseLines.time)
    }

    static func line(_ day: HealthDayView) -> String {
        var parts = [Self.day(day.day)]
        if let asleep = day.asleepMinutes { parts.append(L.format("health.lineSleep", SenseLines.duration(Double(asleep) * 60))) }
        if let steps = day.steps { parts.append(L.format("health.lineSteps", steps.formatted())) }
        return parts.joined(separator: " · ")
    }
}

struct SenseValueRow: View {
    let title: String
    let value: String
    let showsChevron: Bool

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Text(title)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(value)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmMuted)
            if showsChevron {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .contentShape(Rectangle())
    }
}
