import HimawariCore
import HimawariDesign
import SwiftUI

struct DataExportPage: View {
    let store: DataExportStore
    @State private var choosingPlace = false

    var body: some View {
        SettingsPage(title: M.exportAction) {
            switch store.phase {
            case .loading:
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .outsideRowCard()
            case .unreachable:
                LoadFailedState(title: M.exportUnreachable) { store.reload() }
                    .outsideRowCard()
            case .idle:
                offer(warning: nil)
            case .failed(let code):
                offer(warning: M.exportFailed(code))
            case .running(let progress):
                running(progress)
            case .ready(let ready):
                contents(ready)
            }
        }
        .task(id: store.round) { await store.follow() }
        .onChange(of: store.saving) { _, saving in
            if case .downloaded = saving { choosingPlace = true }
        }
        .fileMover(isPresented: $choosingPlace, file: downloadedFile) { result in
            if case .success = result { store.saved() }
        }
    }

    private var downloadedFile: URL? {
        if case .downloaded(let file) = store.saving { return file }
        return nil
    }

    @ViewBuilder private func offer(warning: String?) -> some View {
        note(M.exportLead)
        if let warning { alert(warning) }
        if store.problem == .start { alert(M.exportStartFailed) }
        wideButton(M.exportStart) { Task { await store.start(reason: M.exportAction) } }
        note(M.exportNote)
    }

    @ViewBuilder private func running(_ progress: DataExportStore.Progress?) -> some View {
        SettingsGroup(label: nil) {
            VStack(alignment: .leading, spacing: SL.rowGap) {
                SettingsRow(
                    icon: nil,
                    title: M.exportWorking,
                    detail: progress.flatMap { M.exportStage($0.stage, done: $0.done, total: $0.total) })
                if let progress, progress.total > 0, progress.stage != "finishing" {
                    ProgressView(value: Double(min(progress.done, progress.total)), total: Double(progress.total))
                } else {
                    ProgressView().progressViewStyle(.linear)
                }
            }
            .tint(Color.hmText)
            .accessibilityElement(children: .combine)
        }
        note(M.exportLeave)
    }

    @ViewBuilder private func contents(_ ready: DataExportStore.Ready) -> some View {
        SettingsGroup(label: M.exportContents) {
            ForEach(M.exportContentRows, id: \.self) { name in
                SettingsRow(icon: nil, title: name)
            }
        }
        if let expiresAt = ready.expiresAt {
            note(M.exportKeptUntil(expiresAt, now: Date()))
        }
        saveControl(ready)
        if store.problem == .remove { alert(M.exportRemoveFailed) }
        DestructiveRow(title: M.exportRemove) { Task { await store.removeFromServer() } }
    }

    @ViewBuilder private func saveControl(_ ready: DataExportStore.Ready) -> some View {
        switch store.saving {
        case .downloading(let received):
            SettingsGroup(label: nil) {
                VStack(alignment: .leading, spacing: SL.rowGap) {
                    SettingsRow(icon: nil, title: M.exportDownloading(received: received, total: ready.archive.sizeBytes))
                    ProgressView(value: Double(received), total: Double(ready.archive.sizeBytes))
                }
                .tint(Color.hmText)
                .accessibilityElement(children: .combine)
            }
        case .saved:
            note(M.exportSaved)
            wideButton(M.exportSave) { Task { await store.save() } }
        case .downloaded:
            wideButton(M.exportSave) { choosingPlace = true }
        case .interrupted:
            alert(M.exportInterrupted)
            wideButton(M.exportSave) { Task { await store.save() } }
        case .damaged:
            alert(M.exportDamaged)
            wideButton(M.exportSave) { Task { await store.save() } }
        case .none:
            wideButton(M.exportSave) { Task { await store.save() } }
        }
    }

    private func wideButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).frame(maxWidth: .infinity)
        }
        .prominentButton(.bordered)
        .controlSize(.large)
        .outsideRowCard()
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, SL.groupLabelPadding)
            .outsideRowCard()
    }

    private func alert(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmDanger)
            .padding(.horizontal, SL.groupLabelPadding)
            .outsideRowCard()
    }
}
