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
        List {
            if rounds.isEmpty {
                ContentUnavailableView(L.text("tasks.empty"), systemImage: "list.bullet")
                    .listRowBackground(Color.clear)
            } else {
                Section {
                    ForEach(rounds, id: \.messageId) { message in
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
                } footer: {
                    Text(L.text("tasks.subtitle"))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        }
        .backgroundListStyle()
        .scrollContentBackground(.hidden)
        .background(Color.hmBackground)
        .navigationTitle(L.text("tasks.title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task(id: rounds.compactMap(\.runId)) {
            await store.loadRoundSummaries(rounds.compactMap(\.runId))
        }
    }

    private func title(_ message: ThreadMessage, runId: String) -> String {
        store.roundSummaries[runId]?.title ?? store.texts[message.contentRef] ?? ""
    }

    private var rounds: [ThreadMessage] {
        store.messages(in: threadId).filter { $0.role == .owner && $0.runId != nil }.reversed()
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
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .lineLimit(2)
            HStack(spacing: DesignTokens.Size.rowGap) {
                if let at {
                    Text(at, format: .relative(presentation: .named))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
                if subthreads > 0 {
                    HStack(spacing: DesignTokens.Chat.backgroundRowLineGap) {
                        Icon(.subtask, size: DesignTokens.IconSize.chevron)
                        Text(L.format("tasks.round.split", subthreads))
                    }
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityIdentifier("tasks.round.split")
                }
                if working {
                    Text(L.text("background.tag.working"))
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmText)
                }
            }
        }
        .padding(.vertical, DesignTokens.Chat.backgroundRowPaddingY)
        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

public struct RoundPage: View {
    let store: ChatStore
    let threadId: String
    let runId: String
    @State private var failedRuns: Set<String> = []
    @State private var treeFailed = false

    public init(store: ChatStore, threadId: String, runId: String) {
        self.store = store
        self.threadId = threadId
        self.runId = runId
    }

    public var body: some View {
        List {
            if let words {
                Section {
                    Text(words)
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                } header: {
                    sectionTitle(L.text("tasks.round.asked"))
                }
            }
            ForEach(runs) { run in
                Section {
                    runRows(run.runId)
                } header: {
                    if run.kind == .owner {
                        sectionTitle(L.text("tasks.round.steps"))
                    } else {
                        HStack(spacing: DesignTokens.Chat.backgroundRowLineGap) {
                            Icon(.arrowBackUp, size: DesignTokens.IconSize.chevron)
                            sectionTitle(L.format("tasks.round.after", causes(run)))
                        }
                        .foregroundStyle(Color.hmMuted)
                        .accessibilityIdentifier("tasks.round.followUp")
                    }
                }
            }
            if treeFailed {
                Section {
                    VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                        Text(L.text("tasks.round.treeUnreadable"))
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmMuted)
                        Button(L.text("tasks.round.retry")) {
                            Task { await loadTree() }
                        }
                    }
                    .accessibilityIdentifier("tasks.round.treeUnreadable")
                }
            }
        }
        .backgroundListStyle()
        .scrollContentBackground(.hidden)
        .background(Color.hmBackground)
        .navigationTitle(L.text("process.sheet.title"))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task(id: runId) {
            await load(runId)
            await loadTree()
        }
    }

    @ViewBuilder
    private func runRows(_ id: String) -> some View {
        switch RoundSteps.of(records: store.executions[id], failed: failedRuns.contains(id)) {
        case let .steps(steps):
            ForEach(StepTreeRow.rows(runId: id, steps: steps, work: tree?.work, under: nil)) { row in
                StepTreeRowLink(store: store, row: row, threadId: threadId, work: tree?.work)
            }
        case .noTools:
            Text(L.text("tasks.round.noSteps"))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmMuted)
            ForEach(StepTreeRow.rows(runId: id, steps: [], work: tree?.work, under: nil)) { row in
                StepTreeRowLink(store: store, row: row, threadId: threadId, work: tree?.work)
            }
        case .unreadable:
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                Text(L.text("tasks.round.unreadable"))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmMuted)
                Button(L.text("tasks.round.retry")) {
                    Task { await load(id) }
                }
            }
        case .loading:
            ProgressView()
                .frame(maxWidth: .infinity, alignment: .leading)
                .task(id: id) { await load(id) }
        }
    }

    private var tree: TaskTree? { store.taskTrees[runId] }

    private var runs: [TaskTree.RoundRun] {
        if let runs = tree?.runs, !runs.isEmpty { return runs.sorted { $0.startedAt < $1.startedAt } }
        return [TaskTree.RoundRun(runId: runId, startedAt: .distantPast, kind: .owner, causedBy: [])]
    }

    private func causes(_ run: TaskTree.RoundRun) -> String {
        run.causedBy.compactMap { tree?.work.subthread($0).map(BackgroundWorkText.name) }.joined(separator: L.text("tasks.round.causeSeparator"))
    }

    private func load(_ id: String) async {
        failedRuns.remove(id)
        await store.showExecution(id, in: threadId)
        if store.executions[id] == nil { failedRuns.insert(id) }
    }

    private func loadTree() async {
        treeFailed = false
        treeFailed = !(await store.loadTaskTree(runId))
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
    }

    private var words: String? {
        guard let message = store.messages(in: threadId).first(where: { $0.role == .owner && $0.runId == runId }),
              let text = store.texts[message.contentRef], !text.isEmpty
        else { return nil }
        return text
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
            NavigationLink {
                StepPage(step: step, picture: picture(runId))
            } label: {
                StepRow(step: step, picture: picture(runId))
            }
            .accessibilityLabel(Text("\(step.title), \(StepLook.took(step))"))
            .accessibilityIdentifier("tasks.step")
        case let .subthread(subthread, last):
            NavigationLink {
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
            Icon(.subtask, size: DesignTokens.IconSize.listRow)
                .foregroundStyle(subthread.tag == .working ? Color.hmSun : Color.hmText)
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(BackgroundWorkText.name(subthread))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, DesignTokens.Chat.backgroundRowPaddingY)
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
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
            ? L.format("tasks.subthread.steps", loaded.reduce(0) { $0 + ProcessLine.steps(from: $1).count })
            : nil
        let parts = [status, steps].compactMap { $0 }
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
                        Button(action: close) { Icon(.x, size: DesignTokens.IconSize.glassButton) }
                            .accessibilityLabel(Text(L.text("process.sheet.close")))
                    }
                }
        }
    }
}
