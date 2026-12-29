import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

struct ActsOnWork: ViewModifier {
    let model: AppModel
    let actions: DeviceActionsModel?
    @Binding var browserSignIn: PendingApproval?

    func body(content: Content) -> some View {
        content
            .environment(\.chatStopRun, stopRun)
            .environment(\.chatStopBackground, stopBackground)
            .environment(\.chatApprovalCard, approvalCard)
    }

    private var approvalCard: (@MainActor (String, @escaping () -> Void, @escaping () -> Void) -> AnyView)? {
        guard let actions else { return nil }
        return { runId, openList, leavePage in
            AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList) { approval in
                leavePage()
                browserSignIn = approval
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
            finishedToday: { chat.finishedToday.count },
            underWay: { openApprovals in AnyView(OngoingJobSections(store: chat, threadId: threadId, openApprovals: openApprovals, close: close)) },
            finished: { AnyView(FinishedTodaySections(store: chat)) },
            rounds: { rounds(chat, threadId: threadId) },
            refresh: { await chat.refreshBackgroundWork() }
        )
    }

    @MainActor
    private static func rounds(_ chat: ChatStore, threadId: String) -> AnyView {
        #if os(macOS)
        AnyView(MacTasksPage(store: chat, threadId: threadId))
        #else
        AnyView(TasksPage(store: chat, threadId: threadId))
        #endif
    }
}
