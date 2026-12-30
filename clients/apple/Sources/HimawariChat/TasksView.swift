import HimawariCore
import HimawariDesign
import SwiftUI

public struct TasksPage: View {
    let store: ChatStore
    let threadId: String

    public init(store: ChatStore, threadId: String) {
        self.store = store
        self.threadId = threadId
    }

    public var body: some View {
        GroupedPage(L.text("tasks.title")) {
            if rounds.isEmpty {
                UnavailableState(L.text("tasks.empty"), systemImage: "list.bullet")
                    .listRowBackground(Color.clear)
            } else {
                ForEach(days) { day in
                    Section {
                        ForEach(day.rounds, id: \.messageId) { row($0) }
                    } header: {
                        Text(day.title).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .task(id: rounds.compactMap(\.runId)) {
            await store.loadRoundSummaries(rounds.compactMap(\.runId))
        }
    }

    @ViewBuilder private func row(_ message: ThreadMessage) -> some View {
        if let runId = message.runId {
            NavigationLink {
                RoundPage(store: store, threadId: threadId, runId: runId)
            } label: {
                RoundRow(
                    words: title(message, runId: runId),
                    at: BubbleDates.date(message.committedAt),
                    working: store.run(runId, in: threadId)?.isWorking == true,
                    subthreads: store.roundSummaries[runId]?.subthreadCount ?? 0
                )
            }
            .accessibilityIdentifier("tasks.round")
        }
    }

    private var days: [RoundDay] { store.roundDays(in: threadId) }

    private func title(_ message: ThreadMessage, runId: String) -> String {
        store.roundTitle(message, runId: runId)
    }

    private var rounds: [ThreadMessage] { store.rounds(in: threadId) }
}

struct RoundDay: Identifiable {
    let title: String
    var rounds: [ThreadMessage]
    var id: String { rounds.first?.messageId ?? title }
}

extension ChatStore {
    func rounds(in threadId: String) -> [ThreadMessage] {
        messages(in: threadId).filter { $0.role == .owner && $0.runId != nil }.reversed()
    }

    func roundTitle(_ message: ThreadMessage, runId: String) -> String {
        roundSummaries[runId]?.title ?? texts[message.contentRef] ?? ""
    }

    func roundDays(in threadId: String) -> [RoundDay] {
        var days: [RoundDay] = []
        for round in rounds(in: threadId) {
            let title = BubbleDates.date(round.committedAt).map { BubbleTime.day($0, now: Date()) } ?? ""
            if days.last?.title == title {
                days[days.count - 1].rounds.append(round)
            } else {
                days.append(RoundDay(title: title, rounds: [round]))
            }
        }
        return days
    }
}

private struct RoundRow: View {
    let words: String
    let at: Date?
    let working: Bool
    let subthreads: Int

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(words)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
            HStack(spacing: DesignTokens.Size.rowGap) {
                if let at {
                    Text(at, format: .dateTime.hour().minute())
                }
                if subthreads > 0 {
                    HStack(spacing: DesignTokens.Chat.backgroundRowLineGap) {
                        Icon(.subtask, size: DesignTokens.IconSize.chevron)
                        Text(L.format("tasks.round.split", subthreads))
                    }
                    .accessibilityIdentifier("tasks.round.split")
                }
                if working {
                    Text(L.text("background.tag.working"))
                        .foregroundStyle(Color.hmText)
                }
            }
            .font(.footnote)
            .foregroundStyle(Color.hmMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

public struct RoundPage: View {
    let store: ChatStore
    let threadId: String
    let runId: String
    @State private var reading = RoundReading()

    public init(store: ChatStore, threadId: String, runId: String) {
        self.store = store
        self.threadId = threadId
        self.runId = runId
    }

    public var body: some View {
        GroupedPage(L.text("process.sheet.title")) {
            if let words = store.roundWords(runId, in: threadId) {
                Section {
                    Text(words)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                } header: {
                    Text(L.text("tasks.round.asked")).foregroundStyle(Color.hmMuted)
                }
            }
            RoundSections(store: store, threadId: threadId, runId: runId, reading: reading)
        }
        .task(id: runId) { await reading.open(runId, in: threadId, store: store) }
        .readsStepResults(of: store.roundRuns(runId).map { StepResultRun(runId: $0.runId, threadId: threadId) }, from: store)
    }
}

@MainActor
@Observable
final class RoundReading {
    private(set) var failedRuns: Set<String> = []
    private(set) var treeFailed = false

    func open(_ runId: String, in threadId: String, store: ChatStore) async {
        await load(runId, in: threadId, store: store)
        await loadTree(runId, store: store)
    }

    func load(_ id: String, in threadId: String, store: ChatStore) async {
        failedRuns.remove(id)
        await store.showExecution(id, in: threadId)
        if store.executions[id] == nil { failedRuns.insert(id) }
    }

    func loadTree(_ runId: String, store: ChatStore) async {
        treeFailed = false
        treeFailed = !(await store.loadTaskTree(runId))
    }
}

extension ChatStore {
    func roundRuns(_ runId: String) -> [TaskTree.RoundRun] {
        if let runs = taskTrees[runId]?.runs, !runs.isEmpty { return runs.sorted { $0.startedAt < $1.startedAt } }
        return [TaskTree.RoundRun(runId: runId, startedAt: .distantPast, kind: .owner, causedBy: [])]
    }

    func roundWords(_ runId: String, in threadId: String) -> String? {
        guard let message = messages(in: threadId).first(where: { $0.role == .owner && $0.runId == runId }),
              let text = texts[message.contentRef], !text.isEmpty
        else { return nil }
        return text
    }
}

struct RoundSections: View {
    let store: ChatStore
    let threadId: String
    let runId: String
    let reading: RoundReading

    var body: some View {
        if let refusal = store.refusal(ofRun: runId, in: threadId) {
            ModelRefusalSections(refusal: refusal)
        }
        ForEach(runs) { run in
            Section {
                runRows(run.runId)
            } header: {
                if run.kind == .owner {
                    sectionTitle(tally(run).after(L.text("tasks.round.steps")))
                } else {
                    HStack(spacing: DesignTokens.Chat.backgroundRowLineGap) {
                        Icon(.arrowBackUp, size: DesignTokens.IconSize.chevron)
                        sectionTitle(tally(run).after(L.format("tasks.round.after", causes(run))))
                    }
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityIdentifier("tasks.round.followUp")
                }
            }
        }
        if reading.treeFailed {
            Section {
                VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                    Text(L.text("tasks.round.treeUnreadable"))
                        .foregroundStyle(Color.hmMuted)
                    Button(L.text("tasks.round.retry")) {
                        Task { await reading.loadTree(runId, store: store) }
                    }
                }
                .accessibilityIdentifier("tasks.round.treeUnreadable")
            }
        }
    }

    private func tally(_ run: TaskTree.RoundRun) -> StepTally { StepTally(store.steps(ofRun: run.runId)) }

    @ViewBuilder
    private func runRows(_ id: String) -> some View {
        switch RoundSteps.of(records: store.executions[id], failed: reading.failedRuns.contains(id), line: store.run(id, in: threadId)?.progress?.line) {
        case let .steps(steps):
            ForEach(StepTreeRow.rows(runId: id, steps: steps, work: tree?.work, under: nil)) { row in
                StepTreeRowLink(store: store, row: row, threadId: threadId, work: tree?.work)
            }
        case let .underWay(line):
            ProcessRowView(line: line)
        case .noTools:
            Text(L.text("tasks.round.noSteps"))
                .foregroundStyle(Color.hmMuted)
            ForEach(StepTreeRow.rows(runId: id, steps: [], work: tree?.work, under: nil)) { row in
                StepTreeRowLink(store: store, row: row, threadId: threadId, work: tree?.work)
            }
        case .unreadable:
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                Text(L.text("tasks.round.unreadable"))
                    .foregroundStyle(Color.hmMuted)
                Button(L.text("tasks.round.retry")) {
                    Task { await reading.load(id, in: threadId, store: store) }
                }
            }
        case .loading:
            ProgressView()
                .frame(maxWidth: .infinity, alignment: .leading)
                .task(id: id) { await reading.load(id, in: threadId, store: store) }
        }
    }

    private var tree: TaskTree? { store.taskTrees[runId] }

    private var runs: [TaskTree.RoundRun] { store.roundRuns(runId) }

    private func causes(_ run: TaskTree.RoundRun) -> String {
        run.causedBy.compactMap { tree?.work.subthread($0).map(BackgroundWorkText.name) }.joined(separator: L.text("tasks.round.causeSeparator"))
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Color.hmMuted)
    }
}

struct StepTreeRowLink: View {
    let store: ChatStore
    let row: StepTreeRow
    let threadId: String
    let work: BackgroundWork?

    var body: some View {
        switch row {
        case let .step(step, runId):
            let result = store.stepResults[runId]?[step.id]
            PageLink {
                StepPage(step: step, result: result, writing: store.writingSteps[runId]?.contains(step.id) == true, picture: picture(runId), round: store.steps(ofRun: runId))
            } label: {
                StepRow(step: step, result: result, picture: picture(runId))
            }
            .accessibilityLabel(Text("\(step.heading(result)), \(step.ending(result))"))
            .accessibilityIdentifier("tasks.step")
        case let .subthread(subthread, last):
            PageLink {
                SubthreadPage(store: store, subthreadId: subthread.subthreadId, work: work)
            } label: {
                TreeSubthreadRow(store: store, subthread: subthread)
                    .padding(.leading, DesignTokens.Chat.backgroundLayerIndent)
                    .background(alignment: .leading) { TreeLine(last: last) }
            }
            .accessibilityIdentifier("tasks.subthread")
        }
    }

    private func picture(_ runId: String) -> StepPictureLoader {
        let store = store, threadId = threadId
        return { sequence in await store.stepImage(threadId: threadId, runId: runId, sequence: sequence) }
    }
}

struct TreeLine: View {
    let last: Bool

    var body: some View {
        GeometryReader { box in
            let x = DesignTokens.IconSize.listRow / 2
            Path { path in
                path.move(to: CGPoint(x: x, y: -DesignTokens.Chat.backgroundRowPaddingY))
                path.addLine(to: CGPoint(x: x, y: last ? box.size.height / 2 : box.size.height + DesignTokens.Chat.backgroundRowPaddingY))
                path.move(to: CGPoint(x: x, y: box.size.height / 2))
                path.addLine(to: CGPoint(x: DesignTokens.Chat.backgroundLayerIndent - DesignTokens.Chat.backgroundRowLineGap, y: box.size.height / 2))
            }
            .stroke(Color.hmMuted.opacity(DesignTokens.Chat.backgroundTreeLineOpacity), lineWidth: DesignTokens.IconSize.stroke)
        }
        .frame(width: DesignTokens.Chat.backgroundLayerIndent)
        .accessibilityHidden(true)
    }
}

struct TreeSubthreadRow: View {
    let store: ChatStore
    let subthread: BackgroundWork.Subthread

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Icon(subthread.onlineComputer == true ? .world : .subtask, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(BackgroundWorkText.place(subthread))
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .task(id: subthread.runs.map(\.updatedAt)) {
            for run in subthread.runs { await store.showExecution(run.runId, in: subthread.subthreadId) }
        }
    }

    private var detail: String? {
        let status = subthread.tag.map(BackgroundWorkText.tag)
        let loaded = subthread.runs.compactMap { store.executions[$0.runId] }
        let steps = loaded.count == subthread.runs.count && !subthread.runs.isEmpty
            ? L.format("tasks.subthread.steps", loaded.reduce(0) { $0 + ProcessStep.all(in: $1).count })
            : nil
        let parts = [subthread.onlineComputer == true ? subthread.title : nil, status, steps].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

struct RoundSheet: View {
    let store: ChatStore
    let threadId: String
    let runId: String
    let close: () -> Void

    public var body: some View {
        NavigationStack {
            RoundPage(store: store, threadId: threadId, runId: runId)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SystemCloseButton(action: close)
                    }
                }
        }
    }
}
