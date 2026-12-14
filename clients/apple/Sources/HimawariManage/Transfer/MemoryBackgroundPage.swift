import HimawariDesign
import SwiftUI

struct MemoryBackgroundReport: Equatable {
    let summary: ServerStatusReport.Summary
    let waiting: [ServerStatusReport.Line]
    let retries: [ServerStatusReport.Line]
    let lastDay: [ServerStatusReport.Line]
    let footer: String

    init(_ detail: ServerStatus.MemoryBackground, now: Date = Date()) {
        let level = ServerStatusReport.level(memoryBackground: detail.state)
        summary = ServerStatusReport.Summary(
            level: level,
            title: M.memoryBackgroundHeadline(detail),
            detail: M.memoryBackgroundExplanation(detail, now: now))
        var waiting: [ServerStatusReport.Line] = []
        for name in ["memory-cascade", "memory-dream", "memory-episode"] {
            if name == "memory-dream" {
                guard let dream = detail.dream else { continue }
                waiting.append(ServerStatusReport.Line(
                    title: M.memoryWorkName(name),
                    detail: M.memoryDreamNote(dream, now: now),
                    value: M.memoryDreamValue(dream.state),
                    level: dream.late ? .warning : nil))
                continue
            }
            guard let item = detail.queue.first(where: { $0.name == name }) else { continue }
            let note: String
            if let oldest = item.oldestAt.flatMap(Timestamp.parse), item.count > 0 {
                note = M.memoryQueuedSince(name, at: M.statusMoment(oldest, now: now))
            } else {
                note = name == "memory-episode" ? M.memoryNothingToSummarize : M.memoryWorkNote(name)
            }
            waiting.append(ServerStatusReport.Line(
                title: M.memoryWorkName(name),
                detail: note,
                value: M.memoryWorkCount(name, count: item.count, more: item.more),
                level: item.late ? .warning : nil))
        }
        self.waiting = waiting
        retries = detail.retries.map { retry in
            ServerStatusReport.Line(
                title: M.memoryWorkName(retry.name),
                detail: M.memoryRetryNote(retry, now: now),
                value: M.memoryRetryAt(retry, now: now),
                level: .warning)
        }
        lastDay = [
            ServerStatusReport.Line(title: M.memoryDone, detail: nil, value: M.memoryBatches(detail.completedLastDay), level: nil),
            ServerStatusReport.Line(
                title: M.memoryGaveUp(detail.gaveUpAfterAttempts),
                detail: nil,
                value: M.memoryBatches(detail.gaveUpLastDay),
                level: detail.gaveUpLastDay > 0 ? .warning : nil),
        ]
        footer = M.memoryBackgroundFooter(detail)
    }
}

struct MemoryBackgroundPage: View {
    let store: ServerStatusStore
    let openTidyUps: () -> Void
    let back: () -> Void

    var body: some View {
        SettingsPage(title: M.memoryBackgroundName, iconRows: false) {
            switch store.phase {
            case .loading:
                ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            case .failed(let failure):
                ContentUnavailableView {
                    Label(M.statusFailureTitle(failure), systemImage: ServerStatusPage.failureSymbol(failure))
                } description: {
                    Text(M.statusFailureDetail(failure, since: store.unreachableSince, retrySeconds: ServerStatusStore.retryAfterFailureSeconds))
                } actions: {
                    Button(M.tryAgain) { Task { await store.load() } }
                        .buttonStyle(.bordered)
                }
                .frame(minHeight: DesignTokens.Size.emptyMinHeight)
            case .loaded(let status):
                if let detail = status.memoryBackground {
                    loaded(MemoryBackgroundReport(detail))
                } else {
                    ContentUnavailableView(M.statusLevelValue(.unchecked), systemImage: "questionmark.circle")
                        .frame(minHeight: DesignTokens.Size.emptyMinHeight)
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.keepFresh() }
    }

    @ViewBuilder private func loaded(_ report: MemoryBackgroundReport) -> some View {
        Section {
            ServerStatusSummaryRow(summary: report.summary)
        }
        Section {
            ForEach(report.waiting, id: \.title) { ServerStatusLineRow(line: $0) }
        } header: {
            Text(M.memoryWaitingHeader).foregroundStyle(Color.hmMuted)
        }
        if !report.retries.isEmpty {
            Section {
                ForEach(report.retries, id: \.title) { ServerStatusLineRow(line: $0) }
            } header: {
                Text(M.memoryRetryHeader).foregroundStyle(Color.hmMuted)
            }
        }
        Section {
            ForEach(report.lastDay, id: \.title) { ServerStatusLineRow(line: $0) }
            Button(action: openTidyUps) {
                HStack {
                    Text(M.memoryOpenTidyUps).foregroundStyle(Color.hmText)
                    Spacer()
                    Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                        .foregroundStyle(Color.hmMuted)
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .accessibilityIdentifier("memory-background-tidy-ups")
        } header: {
            Text(M.memoryLastDayHeader).foregroundStyle(Color.hmMuted)
        } footer: {
            Text(report.footer).foregroundStyle(Color.hmMuted)
        }
    }
}
