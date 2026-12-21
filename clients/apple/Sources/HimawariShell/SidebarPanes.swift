import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI

public struct MainChatPane: View {
    private let model: AppModel
    private let chat: ChatStore
    private let draft: String
    private let openSkill: ((String) -> Void)?
    @State private var lookup: MainThreadLookup
    @State private var lookupAttempt = 0
    @Environment(\.scenePhase) private var scenePhase

    public init(model: AppModel, chat: ChatStore, draft: String = "", openSkill: ((String) -> Void)? = nil) {
        self.openSkill = openSkill
        self.model = model
        self.chat = chat
        self.draft = draft
        _lookup = State(initialValue: MainThreadLookup(locator: MainThreadLocator(api: model.api, confirmKey: model.confirmKey), store: model.deviceStore))
    }

    public var body: some View {
        Group {
            if let mainThreadId = lookup.threadId {
                ChatView(store: chat, threadId: mainThreadId, draft: draft)
                    .environment(\.chatStopRun, stopRun)
                    .environment(\.chatStopBackground, stopBackground)
                    .environment(\.chatChooseOption, chooseOption)
                    .modifier(ChatLaunches(api: model.api, confirmKey: model.confirmKey))
                    .environment(\.chatOwnerAwaited, (model.actions?.waitingCount ?? 0) > 0)
                    .environment(\.chatAttachLimits, model.configuration?.attachments)
                    .environment(\.chatOpensSkill, openSkill)
            } else {
                MainThreadConnecting()
            }
        }
        .task(id: lookupAttempt) {
            await lookup.keepLooking()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { lookupAttempt += 1 }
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

    private var chooseOption: @MainActor @Sendable (String, ThreadMessage, MessageOptions.Item) async throws -> Void {
        let chooser = ThreadOptionChooser(api: model.api, confirmKey: model.confirmKey)
        return { threadId, message, item in
            guard let options = message.options else { return }
            try await chooser.choose(threadId: threadId, messageId: message.messageId, options: options, item: item)
        }
    }
}

public struct HerSectionPane: View {
    private let model: AppModel
    private let section: HerSection
    private let workspace: HerWorkspace
    private let talk: (String) -> Void
    private let openChat: () -> Void
    private let opensSkill: String?

    public init(model: AppModel, section: HerSection, workspace: HerWorkspace, talk: @escaping (String) -> Void, openChat: @escaping () -> Void, opensSkill: String? = nil) {
        self.opensSkill = opensSkill
        self.model = model
        self.section = section
        self.workspace = workspace
        self.talk = talk
        self.openChat = openChat
    }

    public var body: some View {
        HerSectionView(
            section: section,
            workspace: workspace,
            actions: model.actions,
            talk: talk,
            openChat: openChat,
            removedThisDevice: { model.removedThisDevice() },
            unsentMessages: { model.unsentMessages },
            messageOpener: { [chat = model.chat, openChat] threadId, messageId in
                guard let chat, chat.canReveal(messageId: messageId, in: threadId) else { return nil }
                return {
                    chat.reveal(messageId: messageId, in: threadId)
                    openChat()
                }
            },
            opensSkill: opensSkill
        )
        .id([section.rawValue, opensSkill])
    }
}
