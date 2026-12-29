#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

public struct MacTasksPage: View {
    private enum Shown: Hashable {
        case subthread(String)
        case round(String)
    }

    private let store: ChatStore
    private let threadId: String
    @State private var selection: Shown?
    @State private var stopping: BackgroundWork.Subthread?
    @State private var stopFailed = false
    @Environment(\.chatStopBackground) private var stopBackground

    public init(store: ChatStore, threadId: String) {
        self.store = store
        self.threadId = threadId
    }

    public var body: some View {
        ListAndDetail(ids, selection: $selection) {
            ForEach(matters) { matter in
                Section {
                    ForEach(matter.subthreads) { subthread in
                        ListedRow(Shown.subthread(subthread.subthreadId)) {
                            ListedTitle(BackgroundWorkText.name(subthread), detail: line(subthread))
                                .padding(.leading, CGFloat(matter.depth(of: subthread)) * DesignTokens.Chat.backgroundLayerIndent)
                        }
                        .contextMenu { stopButton(subthread) }
                    }
                } header: {
                    ListedHeader(matter.matter)
                }
            }
            ForEach(store.roundDays(in: threadId)) { day in
                Section {
                    ForEach(day.rounds.compactMap(\.runId), id: \.self) { runId in
                        ListedRow(Shown.round(runId)) { ListedTitle(title(runId), detail: line(runId)) }
                    }
                } header: {
                    ListedHeader(day.title)
                }
            }
        } detail: { shown in
            switch shown {
            case .subthread(let id):
                if let subthread = store.backgroundWork?.subthread(id) {
                    PaneStack { detail(subthread) }
                }
            case .round(let runId):
                PaneStack { MacRoundDetail(store: store, threadId: threadId, runId: runId, title: title(runId), note: line(runId)) }
            }
        } nothing: {
            ContentUnavailableView(L.text("tasks.empty"), systemImage: "list.bullet")
        }
        .task { await store.refreshBackgroundWork() }
        .task(id: runIds) { await store.loadRoundSummaries(runIds) }
        .confirmationDialog(stopping.map(BackgroundWorkText.name) ?? "", isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }), titleVisibility: .visible) {
            Button(L.text("background.stop"), role: .destructive) {
                if let stopping { stop(stopping.subthreadId) }
            }
        }
        .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
    }

    private var ids: [Shown] {
        matters.flatMap(\.subthreads).map { .subthread($0.subthreadId) } + runIds.map(Shown.round)
    }

    private var runIds: [String] { store.rounds(in: threadId).compactMap(\.runId) }

    private var matters: [BackgroundWork.Matter] {
        store.ongoing(in: threadId).jobs.flatMap(\.matters) + store.finishedToday
    }

    private func line(_ subthread: BackgroundWork.Subthread) -> String {
        [subthread.tag.map(BackgroundWorkText.tag), BackgroundWorkText.detail(subthread)].compactMap { $0 }.joined(separator: " · ")
    }

    private func title(_ runId: String) -> String {
        store.rounds(in: threadId).first { $0.runId == runId }.map { store.roundTitle($0, runId: runId) } ?? ""
    }

    private func line(_ runId: String) -> String {
        let at = store.rounds(in: threadId).first { $0.runId == runId }.flatMap { BubbleDates.date($0.committedAt) }
        let split = store.roundSummaries[runId]?.subthreadCount ?? 0
        return [
            at.map(BackgroundWorkText.time),
            store.run(runId, in: threadId)?.isWorking == true ? L.text("background.tag.working") : nil,
            split > 0 ? L.format("tasks.round.split", split) : nil,
        ].compactMap { $0 }.joined(separator: " · ")
    }

    private func detail(_ subthread: BackgroundWork.Subthread) -> some View {
        DetailPane(BackgroundWorkText.name(subthread), note: line(subthread)) {
            DetailSections {
                SubthreadSections(store: store, subthreadId: subthread.subthreadId)
            }
            if subthread.status == .open, stopBackground != nil {
                DetailButtons { stopButton(subthread) }
            }
        }
        .loadsOnlineComputer(of: subthread, in: store)
    }

    @ViewBuilder
    private func stopButton(_ subthread: BackgroundWork.Subthread) -> some View {
        if subthread.status == .open, stopBackground != nil {
            Button(role: .destructive) { stopping = subthread } label: {
                Text(L.text("background.stop")).foregroundStyle(Color.hmDanger)
            }
            .accessibilityIdentifier("tasks.stop")
        }
    }

    private func stop(_ subthreadId: String) {
        guard let stopBackground else { return }
        Task {
            do {
                try await stopBackground(subthreadId, nil)
            } catch {
                stopFailed = true
            }
            await store.refreshBackgroundWork()
        }
    }
}

private struct MacRoundDetail: View {
    let store: ChatStore
    let threadId: String
    let runId: String
    let title: String
    let note: String
    @State private var reading = RoundReading()

    var body: some View {
        DetailPane(title, note: note) {
            DetailSections {
                RoundSections(store: store, threadId: threadId, runId: runId, reading: reading)
            }
        }
        .task(id: runId) { await reading.open(runId, in: threadId, store: store) }
        .readsStepResults(of: store.roundRuns(runId).map { StepResultRun(runId: $0.runId, threadId: threadId) }, from: store)
    }
}
#endif
