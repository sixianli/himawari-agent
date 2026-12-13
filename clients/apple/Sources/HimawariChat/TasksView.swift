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
                                    words: store.texts[message.contentRef] ?? "",
                                    at: BubbleDates.date(message.committedAt),
                                    working: store.run(runId, in: threadId)?.isWorking == true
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
    }

    private var rounds: [ThreadMessage] {
        store.messages(in: threadId).filter { $0.role == .owner && $0.runId != nil }.reversed()
    }
}

private struct RoundRow: View {
    let words: String
    let at: Date?
    let working: Bool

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
    @State private var tree: BackgroundWork?
    @State private var loadFailed = false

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
                    sectionTitle("tasks.round.asked")
                }
            }
            Section {
                switch RoundSteps.of(records: store.executions[runId], failed: loadFailed) {
                case let .steps(steps):
                    ForEach(steps) { step in
                        NavigationLink {
                            StepPage(step: step, picture: picture)
                        } label: {
                            StepRow(step: step, picture: picture)
                        }
                        .accessibilityIdentifier("tasks.step")
                    }
                case .noTools:
                    Text(L.text("tasks.round.noSteps"))
                        .hmType(DesignTokens.TypeScale.body)
                        .foregroundStyle(Color.hmMuted)
                case .unreadable:
                    VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                        Text(L.text("tasks.round.unreadable"))
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmMuted)
                        Button(L.text("tasks.round.retry")) {
                            Task { await load() }
                        }
                    }
                case .loading:
                    ProgressView()
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } header: {
                sectionTitle("tasks.round.steps")
            }
            ForEach(matters) { matter in
                Section {
                    ForEach(matter.subthreads) { subthread in
                        NavigationLink {
                            SubthreadPage(store: store, route: SubthreadRoute(matter: matter.matter, subthreadId: subthread.subthreadId), tree: tree)
                        } label: {
                            SubthreadRow(subthread: subthread, icon: subthread.doingIcon.map(ProcessRowView.icon) ?? .point)
                                .padding(.leading, CGFloat(matter.depth(of: subthread)) * DesignTokens.Chat.backgroundLayerIndent)
                        }
                        .accessibilityIdentifier("tasks.subthread")
                    }
                } header: {
                    Text(matter.matter)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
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
            await load()
            tree = await store.taskTree(runId)
        }
    }

    private func load() async {
        loadFailed = false
        await store.showExecution(runId, in: threadId)
        loadFailed = store.executions[runId] == nil
    }

    private var picture: StepPictureLoader {
        let store = store, threadId = threadId, runId = runId
        return { sequence in await store.stepImage(threadId: threadId, runId: runId, sequence: sequence) }
    }

    private func sectionTitle(_ key: String) -> some View {
        Text(L.text(key))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
    }

    private var words: String? {
        guard let message = store.messages(in: threadId).first(where: { $0.role == .owner && $0.runId == runId }),
              let text = store.texts[message.contentRef], !text.isEmpty
        else { return nil }
        return text
    }

    private var matters: [BackgroundWork.Matter] {
        tree?.matters ?? []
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
