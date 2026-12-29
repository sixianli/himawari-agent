import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI

#if os(macOS)
public struct MainChatPane: View {
    private let model: AppModel
    private let chat: ChatStore
    private let doors: MainChatDoors
    @State private var lookup: MainThreadLookup
    @State private var lookupAttempt = 0
    @State private var browserSignIn: PendingApproval?
    @Environment(\.scenePhase) private var scenePhase

    public init(
        model: AppModel,
        chat: ChatStore,
        openApprovals: @escaping () -> Void,
        openMemoryBatch: @escaping @MainActor ([String]) -> Void,
        openModels: @escaping @MainActor () -> Void,
        openSkill: @escaping @MainActor @Sendable (String) -> Void,
        openOwed: @escaping @MainActor ([String]) -> Void
    ) {
        self.model = model
        self.chat = chat
        doors = MainChatDoors(herPage: nil, tasks: nil, approvals: openApprovals, memoryBatch: openMemoryBatch, models: openModels, soul: nil, skill: openSkill, owed: openOwed, project: nil, projectLine: nil)
        _lookup = State(initialValue: MainThreadLookup(locator: MainThreadLocator(api: model.api, confirmKey: model.confirmKey), store: model.deviceStore))
    }

    public var body: some View {
        Group {
            if let mainThreadId = lookup.threadId {
                MainChat(model: model, chat: chat, actions: model.actions, threadId: mainThreadId, covered: false, doors: doors, browserSignIn: $browserSignIn)
                    .opensPhoneCalls(.through(model))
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
}
#endif

public struct HerSectionPane: View {
    private let model: AppModel
    private let section: HerSection
    private let workspace: HerWorkspace
    private let talk: (String) -> Void
    private let openChat: () -> Void
    private let opensMemoryBatch: [String]?
    private let opensModels: Bool
    private let opensSkill: String?
    private let opensOwed: [String]?

    public init(model: AppModel, section: HerSection, workspace: HerWorkspace, talk: @escaping (String) -> Void, openChat: @escaping () -> Void, opensMemoryBatch: [String]? = nil, opensModels: Bool = false, opensSkill: String? = nil, opensOwed: [String]? = nil) {
        self.model = model
        self.section = section
        self.workspace = workspace
        self.talk = talk
        self.openChat = openChat
        self.opensMemoryBatch = opensMemoryBatch
        self.opensModels = opensModels
        self.opensSkill = opensSkill
        self.opensOwed = opensOwed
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
            opensMemoryBatch: opensMemoryBatch,
            opensModels: opensModels,
            opensSkill: opensSkill,
            opensOwed: opensOwed
        )
        .id([section.rawValue, opensSkill] + (opensMemoryBatch ?? []) + (opensOwed ?? []))
    }
}
