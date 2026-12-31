import HimawariCore
import HimawariDesign
import SwiftUI

public struct PerceptionDeletionView: View {
    @State private var model: PerceptionDeletionModel
    @State private var path: [String] = []
    @State private var confirming: PendingDeletion?
    @State private var confirmingKind: SenseItem?
    private let close: () -> Void

    public init(model: PerceptionDeletionModel, opening episodeId: String? = nil, close: @escaping () -> Void) {
        _model = State(initialValue: model)
        _path = State(initialValue: episodeId.map { [$0] } ?? [])
        self.close = close
    }

    public var body: some View {
        NavigationStack(path: $path) {
            GroupedPage(L.text("delete.title")) {
                probed
                content
            }
            .refreshable { await reload() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L.text("senses.close"), systemImage: "xmark", action: close)
                }
            }
            .navigationDestination(for: String.self) { episodeId in
                PerceptionEpisodeDeletionView(model: model, episodeId: episodeId) { path.leave(episodeId) }
            }
        }
        .task { await model.keepLoaded() }
        .confirmationDialog(confirming?.title ?? "", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }), titleVisibility: .visible) {
            if let pending = confirming {
                Button(L.text("detail.delete"), role: .destructive) {
                    confirming = nil
                    Task { await model.delete(pending.target, reason: pending.title) }
                }
            }
            Button(L.text("detail.cancel"), role: .cancel) { confirming = nil }
        } message: {
            Text(L.text("delete.confirmBody"))
        }
        .confirmationDialog(confirmingKind.map { L.format("detail.deleteConfirmTitle", $0.name) } ?? "", isPresented: Binding(get: { confirmingKind != nil }, set: { if !$0 { confirmingKind = nil } }), titleVisibility: .visible) {
            if let item = confirmingKind {
                Button(L.text("detail.delete"), role: .destructive) {
                    confirmingKind = nil
                    Task { await model.senses.deleteAll(item) }
                }
            }
            Button(L.text("detail.cancel"), role: .cancel) { confirmingKind = nil }
        } message: {
            Text(confirmingKind.map { L.format("detail.deleteConfirmBody", $0.name) } ?? "")
        }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { clearNotice() } })) {
            Button(L.text("detail.ok")) { clearNotice() }
        }
    }

    private var plain: some View {
        Picker(L.text("delete.title"), selection: $model.segment) {
            ForEach(PerceptionDeletionSegment.allCases, id: \.self) { segment in
                Text(L.text("delete.segment.\(segment.rawValue)")).tag(segment)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
    }

    @ViewBuilder
    private var probed: some View {
        switch UserDefaults.standard.string(forKey: "probe.variant") {
        case "section":
            Section { plain.listRowBackground(Color.clear).listRowInsets(EdgeInsets()).listRowSeparator(.hidden) }
        case "sectionPicker":
            Section { plain.listRowBackground(Color.clear).listRowInsets(EdgeInsets()) }
        case "separator":
            plain.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        case "still":
            plain.listRowBackground(Color.clear).listRowInsets(EdgeInsets()).listRowSeparator(.hidden).id("probe")
        default:
            plain.listRowBackground(Color.clear).listRowInsets(EdgeInsets()).listRowSeparator(.hidden)
        }
    }

    private func reload() async {
        switch model.segment {
        case .episodes: await model.loadEpisodes()
        case .days: await model.loadDays(reset: true)
        case .kinds: break
        }
    }

    private var notice: String? { model.notice ?? model.senses.notice }

    private func clearNotice() {
        model.notice = nil
        model.senses.notice = nil
    }

    @ViewBuilder
    private var content: some View {
        switch model.segment {
        case .episodes: episodes
        case .days: days
        case .kinds: kinds
        }
    }

    @ViewBuilder
    private var episodes: some View {
        switch model.groupsLoad {
        case .loading where model.groups.isEmpty:
            PerceptionDeletionStatusRow(text: L.text("delete.loading"), busy: true)
        case .failed where model.groups.isEmpty:
            PerceptionDeletionStatusRow(text: L.text("delete.loadFailed"))
        default:
            if model.groups.allSatisfy({ $0.rows.isEmpty }) {
                PerceptionDeletionStatusRow(text: L.text("delete.nothingRecent"))
            }
            ForEach(model.groups.filter { !$0.rows.isEmpty }) { group in
                Section {
                    ForEach(Array(group.rows.enumerated()), id: \.offset) { _, row in
                        episodeRow(row)
                    }
                } header: {
                    SenseListHeader(text: PerceptionDeletionText.dayTitle(group.day, today: model.today))
                }
            }
        }
    }

    @ViewBuilder
    private func episodeRow(_ row: PerceptionDayRow) -> some View {
        if let episode = row.episode {
            NavigationLink(value: episode.id) {
                PerceptionDeletionRow(title: PerceptionDeletionText.title(episode), detail: PerceptionDeletionText.detail(episode))
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                deleteButton { confirming = PendingDeletion(target: .episode(episode.id), title: L.format("delete.confirmEpisode", PerceptionDeletionText.title(episode))) }
            }
        } else if let record = row.record {
            let title = PerceptionDeletionText.title(record)
            askingRow(PendingDeletion(target: .records([record.id]), title: L.format("delete.confirmRecord", title))) {
                PerceptionDeletionRow(title: title, detail: PerceptionDeletionText.detail(record))
            }
        }
    }

    @ViewBuilder
    private var days: some View {
        switch model.daysLoad {
        case .loading where model.days.isEmpty:
            PerceptionDeletionStatusRow(text: L.text("delete.loading"), busy: true)
        case .failed where model.days.isEmpty:
            PerceptionDeletionStatusRow(text: L.text("delete.loadFailed"))
        default:
            Section {
                if model.days.isEmpty {
                    PerceptionDeletionStatusRow(text: L.format("delete.nothingInDays", model.daysReached))
                }
                ForEach(model.days) { day in
                    let title = PerceptionDeletionText.dayTitle(day.day, today: model.today)
                    askingRow(PendingDeletion(target: .day(day.day, deviceId: nil), title: L.format("delete.confirmDay", title))) {
                        PerceptionDeletionRow(title: title, detail: nil, value: L.format("delete.count", day.total))
                    }
                }
                if model.hasEarlierDays {
                    Button(L.text("delete.earlier")) {
                        Task { await model.loadDays() }
                    }
                    .foregroundStyle(Color.hmText)
                }
            } footer: {
                Text(L.text("delete.confirmBody")).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private var kinds: some View {
        Section {
            ForEach(SenseItem.allCases.filter { !$0.recordTypes.isEmpty }, id: \.self) { item in
                Button {
                    confirmingKind = item
                } label: {
                    Label {
                        PerceptionDeletionRow(title: item.name, detail: item.text("records"))
                    } icon: {
                        RowIcon(item.icon)
                    }
                }
                .disabled(!model.canDelete || model.working)
            }
        } footer: {
            Text(L.text("delete.confirmBody")).foregroundStyle(Color.hmMuted)
        }
    }

    private func askingRow(_ pending: PendingDeletion, @ViewBuilder label: () -> some View) -> some View {
        Button {
            confirming = pending
        } label: {
            label()
        }
        .disabled(!model.canDelete || model.working)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            deleteButton { confirming = pending }
        }
    }

    private func deleteButton(_ action: @escaping () -> Void) -> some View {
        Button(role: .destructive, action: action) {
            Text(L.text("delete.swipe"))
        }
        .disabled(!model.canDelete || model.working)
    }
}

struct PendingDeletion: Equatable {
    let target: PerceptionDeletionTarget
    let title: String
}

struct PerceptionEpisodeDeletionView: View {
    let model: PerceptionDeletionModel
    let episodeId: String
    let back: () -> Void
    @State private var snapshot: PerceptionEpisodeSnapshot?
    @State private var failed = false
    @State private var confirming = false
    @State private var confirmingRecord: PerceptionRecordView?

    var body: some View {
        GroupedPage(snapshot?.episode.map(PerceptionDeletionText.title) ?? L.text("delete.episode")) {
            if let snapshot {
                Section {
                    ForEach(snapshot.records) { record in
                        Button {
                            confirmingRecord = record
                        } label: {
                            PerceptionDeletionRow(title: PerceptionDeletionText.title(record), detail: PerceptionDeletionText.detail(record))
                        }
                        .disabled(!model.canDelete || model.working)
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button(L.text("delete.swipe"), role: .destructive) { confirmingRecord = record }
                                .disabled(!model.canDelete || model.working)
                        }
                    }
                } header: {
                    if let episode = snapshot.episode {
                        SenseListHeader(text: PerceptionDeletionText.detail(episode))
                    }
                }
                if model.canDelete, snapshot.episode != nil {
                    Section {
                        Button(role: .destructive) { confirming = true } label: {
                            Text(L.text("delete.wholeEpisode")).foregroundStyle(Color.hmDanger)
                        }
                        .disabled(model.working)
                    } footer: {
                        Text(L.text("delete.confirmBody")).foregroundStyle(Color.hmMuted)
                    }
                }
            } else if failed {
                PerceptionDeletionStatusRow(text: L.text("delete.loadFailed"))
            } else {
                PerceptionDeletionStatusRow(text: L.text("delete.loading"), busy: true)
            }
        }
        .task { await ReadRetry.keepTrying { await loadOnce() } }
        .confirmationDialog(L.text("delete.confirmThisEpisode"), isPresented: $confirming, titleVisibility: .visible) {
            Button(L.text("detail.delete"), role: .destructive) {
                back()
                Task { await model.delete(.episode(episodeId), reason: L.text("delete.confirmThisEpisode")) }
            }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.text("delete.confirmBody"))
        }
        .confirmationDialog(
            confirmingRecord.map { L.format("delete.confirmRecord", PerceptionDeletionText.title($0)) } ?? "",
            isPresented: asksAboutRecord,
            titleVisibility: .visible,
            presenting: confirmingRecord
        ) { record in
            Button(L.text("detail.delete"), role: .destructive) { Task { await deleteRecord(record) } }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: { _ in
            Text(L.text("delete.confirmBody"))
        }
    }

    private var asksAboutRecord: Binding<Bool> {
        Binding(get: { confirmingRecord != nil }, set: { if !$0 { confirmingRecord = nil } })
    }

    private func loadOnce() async -> Bool {
        do {
            snapshot = try await model.episode(episodeId)
            failed = false
            return true
        } catch {
            if !Task.isCancelled { failed = true }
            return false
        }
    }

    private func deleteRecord(_ record: PerceptionRecordView) async {
        guard let current = snapshot else { return }
        let left = current.records.filter { $0.id != record.id }
        if left.isEmpty { back() }
        guard await model.delete(.records([record.id]), reason: L.text("delete.reasonRecord")), !left.isEmpty else { return }
        snapshot = PerceptionEpisodeSnapshot(episode: current.episode, records: left, nextCursor: current.nextCursor)
    }
}

struct PerceptionDeletionRow: View {
    let title: String
    let detail: String?
    var value: String? = nil

    var body: some View {
        LabeledContent {
            if let value {
                Text(value).foregroundStyle(Color.hmMuted)
            }
        } label: {
            Text(title).foregroundStyle(Color.hmText)
            if let detail {
                Text(detail).foregroundStyle(Color.hmMuted)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct SenseListHeader: View {
    let text: String

    var body: some View {
        Text(text).foregroundStyle(Color.hmMuted)
    }
}

struct PerceptionDeletionStatusRow: View {
    let text: String
    var busy = false

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            if busy { ProgressView() }
            Text(text).foregroundStyle(Color.hmMuted)
        }
    }
}

enum PerceptionDeletionText {
    static func title(_ episode: PerceptionEpisodeView) -> String {
        if let summary = firstLine(episode.summary) { return summary }
        if let preview = firstLine(episode.preview) { return preview }
        return senses(episode.senses) ?? L.text("delete.episode")
    }

    static func detail(_ episode: PerceptionEpisodeView) -> String {
        var parts = [span(episode.startedAt, episode.endedAt)]
        if let senses = senses(episode.senses) { parts.append(senses) }
        parts.append(L.format("delete.count", episode.recordCount))
        return parts.joined(separator: " · ")
    }

    static func title(_ record: PerceptionRecordView) -> String {
        firstLine(record.text) ?? firstLine(record.value("placeName")) ?? sense(record.sense)
    }

    static func detail(_ record: PerceptionRecordView) -> String {
        [clock(record.occurredAt), sense(record.sense)].joined(separator: " · ")
    }

    static func sense(_ sense: String) -> String {
        let key = "delete.sense.\(sense)"
        let text = L.text(key)
        return text == key ? sense : text
    }

    static func senses(_ list: [String]) -> String? {
        list.isEmpty ? nil : list.map(sense).joined(separator: L.text("delete.listSeparator"))
    }

    static func firstLine(_ text: String?) -> String? {
        guard let line = text?.split(whereSeparator: \.isNewline).first?.trimmingCharacters(in: .whitespaces), !line.isEmpty else { return nil }
        return line
    }

    static func span(_ start: String, _ end: String) -> String {
        let from = clock(start)
        let to = clock(end)
        return from == to ? from : from + "–" + to
    }

    static func clock(_ timestamp: String) -> String {
        guard let date = PerceptionTime.parse(timestamp) else { return "" }
        let formatter = DateFormatter()
        formatter.locale = Locale.current
        formatter.setLocalizedDateFormatFromTemplate("HHmm")
        return formatter.string(from: date)
    }

    static func dayTitle(_ day: String, today: String?) -> String {
        if day == today { return L.text("delete.today") }
        if let today, day == PerceptionTime.shift(day: today, by: -1) { return L.text("delete.yesterday") }
        guard let noon = PerceptionTime.noon(day) else { return day }
        let formatter = DateFormatter()
        formatter.locale = Locale.current
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.setLocalizedDateFormatFromTemplate("MMMdEEE")
        return formatter.string(from: noon)
    }
}
