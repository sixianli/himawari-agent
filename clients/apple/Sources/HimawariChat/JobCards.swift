import HimawariCore
import HimawariDesign
import SwiftUI

typealias StopsRun = @MainActor @Sendable (_ threadId: String, _ run: ThreadRunSummary) async throws -> Void
typealias StopsBackground = @MainActor @Sendable (_ threadId: String, _ matter: String?) async throws -> Void

extension OngoingJob {
    func canStop(run: StopsRun?, background: StopsBackground?) -> Bool {
        (rounds.isEmpty || run != nil) && (matters.isEmpty || background != nil)
    }
}

extension ChatStore {
    func words(of job: OngoingJob, in threadId: String) -> String {
        if let question = job.question.flatMap({ message($0, in: threadId) }), let raw = texts[question.contentRef] {
            let shown = MessageReply.quoteLine(raw)
            if !shown.isEmpty { return shown }
        }
        return job.title ?? L.text("background.ownIdea")
    }

    func stop(_ job: OngoingJob, in threadId: String, run: StopsRun?, background: StopsBackground?) async -> Bool {
        Haptics.shared.report(.stopPressed)
        var stopped = true
        do {
            for round in job.rounds { try await run?(round.threadId, round.run) }
            for matter in job.matters { try await background?(threadId, matter.matter) }
        } catch {
            stopped = false
        }
        await load(threadId)
        await refreshBackgroundWork()
        return stopped
    }
}

struct JobLine: Equatable {
    let text: String
    let moving: Bool

    init(_ job: OngoingJob, offline: Bool = false) {
        if !job.waitingRuns.isEmpty {
            self.init(text: L.text("process.waiting"), moving: false)
        } else if offline {
            self.init(text: L.text("process.offline"), moving: false)
        } else if case let .working(doing)? = job.round?.progress.line {
            self.init(text: ProcessRowView.text(of: doing) ?? L.text("process.working"), moving: doing.activity != .stalled)
        } else if job.round?.progress.line == .queued {
            self.init(text: L.text("process.queued"), moving: false)
        } else {
            self.init(handedOut: job.matters.flatMap(\.subthreads).filter { $0.status == .open })
        }
    }

    private init(handedOut: [BackgroundWork.Subthread]) {
        let busy = handedOut.last { $0.tag == .working && $0.currentDoing != nil }
            ?? handedOut.last { $0.tag == .working }
            ?? handedOut.last
        let state = busy?.tag ?? .working
        self.init(text: busy?.currentDoing ?? BackgroundWorkText.tag(state), moving: state == .working)
    }

    private init(text: String, moving: Bool) {
        self.text = text
        self.moving = moving
    }
}

public struct JobCards: View {
    let store: ChatStore
    let threadId: String
    let openApprovals: () -> Void
    let close: () -> Void

    public init(store: ChatStore, threadId: String, openApprovals: @escaping () -> Void, close: @escaping () -> Void) {
        self.store = store
        self.threadId = threadId
        self.openApprovals = openApprovals
        self.close = close
    }

    public var body: some View {
        ForEach(store.ongoing(in: threadId).jobs) { job in
            Section {
                JobCard(store: store, threadId: threadId, job: job, openApprovals: openApprovals, close: close)
            }
        }
    }
}

struct JobCard: View {
    let store: ChatStore
    let threadId: String
    let job: OngoingJob
    let openApprovals: () -> Void
    let close: () -> Void
    @Environment(\.chatStopBackground) private var stopBackground
    @Environment(\.chatStopRun) private var stopRun
    @State private var stopFailed = false
    @State private var stopping = false

    var body: some View {
        let words = store.words(of: job, in: threadId)
        HStack(spacing: DesignTokens.Size.rowGap) {
            PageLink {
                JobPage(store: store, threadId: threadId, jobId: job.id, openApprovals: openApprovals, close: close)
            } label: {
                VStack(alignment: .leading, spacing: TasksLayout.lineGap) {
                    Text(words)
                        .font(.headline)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(TasksLayout.nameLines)
                    LiveLine(line: JobLine(job, offline: store.offlineShown))
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .wholeRowLink()
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("background.job.title")
            if job.canStop(run: stopRun, background: stopBackground) {
                Button(action: stop) { Icon(.playerStop, size: DesignTokens.IconSize.taskMark) }
                    .buttonStyle(DotButtonStyle(look: .soft, dot: TasksLayout.stopDot, target: DesignTokens.Size.minTapTarget))
                    .disabled(stopping)
                    .accessibilityLabel(Text(L.format("background.stopThis", words)))
                    .accessibilityIdentifier("background.job.stop")
            }
        }
        .alert(L.text("background.stopFailed"), isPresented: $stopFailed) {}
    }

    private func stop() {
        guard !stopping else { return }
        stopping = true
        Task {
            stopFailed = !(await store.stop(job, in: threadId, run: stopRun, background: stopBackground))
            stopping = false
        }
    }
}

private struct LiveLine: View {
    let line: JobLine
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames
    @ScaledMetric(relativeTo: .subheadline) private var dotSide = TasksLayout.liveDot

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: TasksLayout.columnGap) {
            if line.moving {
                if reduceMotion || stillFrames {
                    dot
                } else {
                    TimelineView(.looping) { dot.opacity(BreathingIcon.opacity(at: $0.date)) }
                }
            }
            Text(line.text.placeOnOneLine)
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
                .lineLimit(TasksLayout.nameLines)
        }
    }

    private var dot: some View {
        Circle()
            .fill(Color.hmText)
            .frame(width: dotSide, height: dotSide)
            .alignmentGuide(.firstTextBaseline) { $0[.bottom] }
            .accessibilityHidden(true)
    }
}

struct JobPage: View {
    let store: ChatStore
    let threadId: String
    let jobId: String
    let openApprovals: () -> Void
    let close: () -> Void

    var body: some View {
        GroupedPage(L.text("background.underWay")) {
            if let job = store.ongoing(in: threadId).jobs.first(where: { $0.id == jobId }) {
                Section {
                    OngoingJobRows(store: store, threadId: threadId, job: job, openApprovals: openApprovals, close: close)
                }
            } else {
                UnavailableState(L.text("background.allDone"), systemImage: "checkmark")
                    .listRowBackground(Color.clear)
            }
        }
        .task { await store.refreshBackgroundWork() }
    }
}

public struct FinishedMatterPage: View {
    let store: ChatStore
    let matterId: String

    public init(store: ChatStore, matterId: String) {
        self.store = store
        self.matterId = matterId
    }

    public var body: some View {
        GroupedPage(L.text("background.tag.done")) {
            if let matter = store.backgroundWork?.matters.first(where: { $0.id == matterId }) {
                Section {
                    MatterRow(matter: matter)
                    if let result = matter.result {
                        Text(result)
                            .foregroundStyle(Color.hmText)
                            .textSelection(.enabled)
                            .accessibilityIdentifier("matter.result")
                    }
                }
                Section { SubthreadRows(store: store, matter: matter) }
            } else {
                UnavailableState(L.text("background.allDone"), systemImage: "checkmark")
                    .listRowBackground(Color.clear)
            }
        }
    }
}
