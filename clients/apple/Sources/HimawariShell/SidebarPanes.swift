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
    private let foundThread: (String) -> Void
    private let projects: ProjectsStore?
    @State private var lookup: MainThreadLookup
    @State private var lookupAttempt = 0
    @Environment(\.scenePhase) private var scenePhase

    public init(
        model: AppModel,
        chat: ChatStore,
        openApprovals: @escaping () -> Void,
        openMemoryBatch: @escaping @MainActor ([String]) -> Void,
        openModels: @escaping @MainActor () -> Void,
        openSkill: @escaping @MainActor @Sendable (String) -> Void,
        openDoneActions: @escaping @MainActor () -> Void,
        openOwed: @escaping @MainActor ([String]) -> Void,
        openProject: @escaping @MainActor (String) -> Void,
        projects: ProjectsStore?,
        foundThread: @escaping (String) -> Void
    ) {
        self.model = model
        self.chat = chat
        self.foundThread = foundThread
        self.projects = projects
        doors = MainChatDoors(herPage: nil, approvals: openApprovals, memoryBatch: openMemoryBatch, models: openModels, skill: openSkill, doneActions: openDoneActions, owed: openOwed, project: openProject)
        _lookup = State(initialValue: MainThreadLookup(locator: MainThreadLocator(api: model.api, confirmKey: model.confirmKey), store: model.deviceStore))
    }

    public var body: some View {
        Group {
            if let mainThreadId = lookup.threadId {
                MainChat(model: model, chat: chat, actions: model.actions, threadId: mainThreadId, covered: false, doors: doors, sharedProjects: projects)
            } else {
                MainThreadConnecting()
            }
        }
        .task(id: lookupAttempt) {
            await lookup.keepLooking()
        }
        .onChange(of: lookup.threadId, initial: true) { _, found in
            if let found { foundThread(found) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { lookupAttempt += 1 }
        }
    }
}

extension AppModel {
    public func macDoors(threadId: String?, talk: @escaping (String) -> Void, openChat: @escaping () -> Void, opening: HerOpening? = nil) -> HerDoors {
        HerDoors(
            actions: actions,
            talk: talk,
            openChat: openChat,
            removedThisDevice: { [self] in removedThisDevice() },
            unsentMessages: { [self] in unsentMessages },
            opening: opening,
            tasks: macTasks(threadId: threadId),
            projectLinks: macProjectLinks(threadId: threadId, openChat: openChat),
            messageOpener: { [weak chat] threadId, messageId in
                guard let chat, chat.canReveal(messageId: messageId, in: threadId) else { return nil }
                return {
                    chat.reveal(messageId: messageId, in: threadId)
                    openChat()
                }
            }
        )
    }

    private func macProjectLinks(threadId: String?, openChat: @escaping () -> Void) -> ProjectLinks? {
        guard let chat, let threadId else { return nil }
        return .inChat(chat, threadId: threadId, leave: openChat)
    }

    private func macTasks(threadId: String?) -> (() -> AnyView)? {
        guard let chat, let threadId else { return nil }
        let stopper = BackgroundWorkStopper(api: api, confirmKey: confirmKey)
        let stop: @MainActor @Sendable (String, String?) async throws -> Void = { threadId, matter in
            try await stopper.stop(threadId: threadId, matter: matter)
        }
        return { AnyView(MacTasksPage(store: chat, threadId: threadId).environment(\.chatStopBackground, stop)) }
    }
}

public struct HerSectionPane: View {
    private let model: AppModel
    private let section: HerSection
    private let workspace: HerWorkspace
    private let doors: HerDoors
    private let openChat: () -> Void

    public init(model: AppModel, section: HerSection, workspace: HerWorkspace, doors: HerDoors, openChat: @escaping () -> Void) {
        self.model = model
        self.section = section
        self.workspace = workspace
        self.doors = doors
        self.openChat = openChat
    }

    public var body: some View {
        HerSectionView(section: section, workspace: workspace, doors: doors)
            .environment(\.findsFileInChat) { [weak chat = model.chat, openChat] file in
                guard let chat, let messageId = chat.messageId(showingFile: file.fileId, in: file.threadId) else { return nil }
                return {
                    chat.reveal(messageId: messageId, in: file.threadId)
                    openChat()
                }
            }
    }
}
#endif
