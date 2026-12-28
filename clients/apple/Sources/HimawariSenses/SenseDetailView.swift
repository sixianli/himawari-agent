import HimawariCore
import HimawariDesign
import os
import SwiftUI

private struct DayLoadKey: Equatable {
    let collecting: Bool
    let active: Bool
}

struct SenseDetailView: View {
    let model: SensesModel
    let item: SenseItem
    var abilities: AnyView? = nil
    @State private var confirming = false
    @State private var stopping = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        GroupedPage(item.name) {
            Section {
                SenseSwitchRow(model: model, item: item) { on in
                    if !on, item.isMirror { stopping = true } else { await model.setSwitch(item, on: on) }
                }
            } footer: {
                if let footer { Text(footer).foregroundStyle(Color.hmMuted) }
            }
            if let abilities { abilities }
            if !item.isMirror, collecting || !lines.isEmpty { todaySection }
            if !item.isMirror {
                Section {
                    DetailFact(L.text("detail.kept"), L.text("intro.keepUntilDeleted"))
                } header: {
                    Text(L.text("detail.keepSection")).foregroundStyle(Color.hmMuted)
                }
            }
            if item.isMirror ? model.serverCopyRemovable(item) : model.canDelete {
                Section {
                    Button(removalTitle, role: .destructive) { confirming = true }
                        .foregroundStyle(Color.hmDanger)
                        .disabled(model.working == item)
                }
            }
        }
        .refreshable { await model.loadDay(item) }
        .task(id: DayLoadKey(collecting: collecting, active: scenePhase == .active)) {
            guard scenePhase == .active else { return }
            await model.keepDayLoaded(item)
        }
        .confirmationDialog(L.format("detail.stopTitle", item.name), isPresented: $stopping, titleVisibility: .visible) {
            Button(L.text("detail.stopKeep")) { Task { await model.turnOff(item) } }
            Button(L.text("detail.stopDelete"), role: .destructive) { Task { await model.turnOffAndClear(item) } }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.text("detail.stopBody"))
        }
        .confirmationDialog(item.isMirror ? item.text("deleteAll") : L.format("detail.deleteConfirmTitle", item.name), isPresented: $confirming, titleVisibility: .visible) {
            Button(L.text("detail.delete"), role: .destructive) {
                Task {
                    if item.isMirror { await model.turnOffAndClear(item) } else { await model.deleteAll(item) }
                }
            }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(item.isMirror ? item.text("confirm") : L.format("detail.deleteConfirmBody", item.name))
        }
    }

    private var collecting: Bool { model.collecting(item) }

    private var lines: [SenseLine] {
        if case let .loaded(day) = model.days[item] { return SenseLines.lines(day) }
        return []
    }

    private var removalTitle: String {
        item.isMirror ? item.text("deleteAll") : L.format("detail.deleteAll", item.name)
    }

    private var footer: String? {
        if model.state(item) == .serverPaused { return SenseState.serverPaused.label }
        guard item.isMirror else { return nil }
        let synced = model.mirrorCounts[item].map { L.format("item.\(item.rawValue).synced", $0) }
        return [synced, item.text("keep")].compactMap(\.self).joined(separator: "\n")
    }

    private var todaySection: some View {
        Section {
            switch model.days[item] {
            case .failed:
                SenseNote(text: L.text("detail.loadFailed"))
            case .loaded where lines.isEmpty:
                SenseNote(text: L.text("detail.nothingYet"))
            case .loaded:
                ForEach(lines) { line in
                    NavigationLink {
                        SenseRecordView(item: item, line: line)
                    } label: {
                        TimedRow(time: SenseLines.time(line.at), name: line.title, note: nil)
                    }
                }
            case .loading, nil:
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            Text(lines.isEmpty ? L.text("detail.todayList") : L.format("detail.today", lines.count))
                .foregroundStyle(Color.hmMuted)
        }
    }
}

struct SenseSwitchRow: View {
    private static let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "himawari", category: "senses")
    let model: SensesModel
    let item: SenseItem
    let change: @MainActor (Bool) async -> Void

    var body: some View {
        ServerSwitch(isOn: model.collecting(item)) { on in
            Self.logger.notice("switch \(item.rawValue, privacy: .public) set on=\(on)")
            await change(on)
        } label: {
            Text(item.text("headline")).foregroundStyle(Color.hmText)
        }
        .disabled(model.working == item)
    }
}

struct SenseNote: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.body)
            .foregroundStyle(Color.hmMuted)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct SenseRecordView: View {
    let item: SenseItem
    let line: SenseLine

    var body: some View {
        DetailPage(item.name) {
            DetailText(L.text("record.what"), line.title)
            if let text = line.record.text, line.record.type == "clipboard.item" {
                DetailText(L.text("record.text"), text)
            }
        } facts: {
            DetailFact(L.text("record.time"), line.at.formatted(date: .abbreviated, time: .shortened))
        }
    }
}
