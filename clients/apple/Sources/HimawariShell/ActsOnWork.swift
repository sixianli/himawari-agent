import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

struct ActsOnWork: ViewModifier {
    let model: AppModel
    let actions: DeviceActionsModel?
    @Binding var passwordAsk: PasswordAsk?

    func body(content: Content) -> some View {
        content
            .environment(\.chatStopRun, stopRun)
            .environment(\.chatStopBackground, stopBackground)
            .environment(\.chatApprovalCard, approvalCard)
    }

    private var approvalCard: (@MainActor (String, @escaping () -> Void, @escaping () -> Void) -> AnyView)? {
        guard let actions else { return nil }
        return { runId, openList, leavePage in
            AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList) { ask in
                leavePage()
                passwordAsk = ask
            })
        }
    }

    private var stopRun: @MainActor @Sendable (String, ThreadRunSummary) async throws -> Void {
        let stopper = ThreadRunStopper(api: model.api, confirmKey: model.confirmKey)
        return { threadId, run in try await stopper.stop(threadId: threadId, run: run) }
    }

    private var stopBackground: @MainActor @Sendable (String, String?) async throws -> Void {
        let stopper = BackgroundWorkStopper(api: model.api, confirmKey: model.confirmKey)
        return { threadId, matter in try await stopper.stop(threadId: threadId, matter: matter) }
    }
}

extension HerWork {
    @MainActor
    static func inChat(_ chat: ChatStore, threadId: String, close: @escaping () -> Void) -> HerWork {
        HerWork(
            jobs: { chat.ongoing(in: threadId).jobs.count },
            underWay: { openApprovals in AnyView(JobCards(store: chat, threadId: threadId, openApprovals: openApprovals, close: close)) },
            finishedToday: {
                chat.finishedToday.map { Finished(id: $0.id, title: $0.matter, result: $0.result, at: $0.updatedAt, runIds: $0.runIds) }
            },
            finished: { AnyView(FinishedMatterPage(store: chat, matterId: $0)) },
            rounds: { rounds(chat, threadId: threadId) },
            roundRuns: { chat.roundRuns(in: threadId) },
            loadRounds: { await chat.loadRoundSummaries($0) },
            refresh: { await chat.refreshBackgroundWork() }
        )
    }

    @MainActor
    private static func rounds(_ chat: ChatStore, threadId: String) -> AnyView {
        #if os(macOS)
        AnyView(MacTasksPage(store: chat, threadId: threadId))
        #else
        AnyView(RoundDaySections(store: chat, threadId: threadId))
        #endif
    }
}
