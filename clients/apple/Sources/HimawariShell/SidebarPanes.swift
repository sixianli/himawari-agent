import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI

#if os(macOS)
public struct MacChatDoors {
    let chat: MainChatDoors

    public init(
        approvals: @escaping () -> Void,
        memoryBatch: @escaping @MainActor ([String]) -> Void,
        models: @escaping @MainActor () -> Void,
        soul: @escaping @MainActor @Sendable () -> Void,
        skill: @escaping @MainActor @Sendable (String) -> Void,
        owed: @escaping @MainActor ([String]) -> Void,
        project: @escaping @MainActor (String) -> Void,
        projectLine: @escaping @MainActor (ProjectLinePlace) -> Void
    ) {
        chat = MainChatDoors(herPage: nil, tasks: nil, approvals: approvals, memoryBatch: memoryBatch, models: models, soul: soul, skill: skill, owed: owed, project: project, projectLine: projectLine)
    }
}

public struct MainChatPane: View {
    private let model: AppModel
    private let chat: ChatStore
    private let doors: MainChatDoors
    private let foundThread: (String) -> Void
    private let projects: ProjectsStore?
    @State private var lookup: MainThreadLookup
    @State private var lookupAttempt = 0
    @State private var passwordAsk: PasswordAsk?
    @Environment(\.scenePhase) private var scenePhase

    public init(model: AppModel, chat: ChatStore, doors: MacChatDoors, projects: ProjectsStore?, foundThread: @escaping (String) -> Void) {
        self.model = model
        self.chat = chat
        self.doors = doors.chat
        self.foundThread = foundThread
        self.projects = projects
        _lookup = State(initialValue: MainThreadLookup(locator: MainThreadLocator(api: model.api, confirmKey: model.confirmKey), store: model.deviceStore))
    }

    public var body: some View {
        Group {
            if let mainThreadId = lookup.threadId {
                MainChat(model: model, chat: chat, actions: model.actions, threadId: mainThreadId, covered: false, doors: doors, sharedProjects: projects, passwordAsk: $passwordAsk)
                    .opensPhoneCalls(.through(model))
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

private struct ProjectTalkPane: View {
    let model: AppModel
    let chat: ChatStore
    let threadId: String
    let doors: MainChatDoors
    @State private var passwordAsk: PasswordAsk?

    var body: some View {
        MainChat(model: model, chat: chat, actions: model.actions, threadId: threadId, covered: false, doors: doors.insidePage, passwordAsk: $passwordAsk)
    }
}

extension AppModel {
    public func macDoors(threadId: String?, talk: @escaping (String) -> Void, openChat: @escaping () -> Void, opening: HerOpening? = nil, chatDoors: MacChatDoors) -> HerDoors {
        HerDoors(
            actions: actions,
            talk: talk,
            openChat: openChat,
            removedThisDevice: { [self] in removedThisDevice() },
            accountClosed: { [self] in accountClosed(eraseAt: $0) },
            unsentMessages: { [self] in unsentMessages },
            opening: opening,
            work: macWork(threadId: threadId, openChat: openChat),
            projectLinks: macProjectLinks(threadId: threadId, doors: chatDoors.chat, openChat: openChat),
            messageOpener: { [weak chat] threadId, messageId in
                guard let chat, chat.canReveal(messageId: messageId, in: threadId) else { return nil }
                return {
                    chat.reveal(messageId: messageId, in: threadId)
                    openChat()
                }
            },
            openApprovals: chatDoors.chat.approvals
        )
    }

    private func macProjectLinks(threadId: String?, doors: MainChatDoors, openChat: @escaping () -> Void) -> ProjectLinks? {
        guard let chat, let threadId else { return nil }
        return .inChat(
            chat,
            threadId: threadId,
            page: { [self] in AnyView(ProjectTalkPane(model: self, chat: chat, threadId: $0, doors: doors).insidePage($1, openMain: openChat)) },
            leave: openChat
        )
    }

    private func macWork(threadId: String?, openChat: @escaping () -> Void) -> HerWork? {
        guard let chat, let threadId else { return nil }
        return .inChat(chat, threadId: threadId, close: openChat)
    }
}

public struct HerSectionPane: View {
    private let model: AppModel
    private let section: HerSection
    private let workspace: HerWorkspace
    private let doors: HerDoors
    private let openChat: () -> Void
    @State private var passwordAsk: PasswordAsk?

    public init(model: AppModel, section: HerSection, workspace: HerWorkspace, doors: HerDoors, openChat: @escaping () -> Void) {
        self.model = model
        self.section = section
        self.workspace = workspace
        self.doors = doors
        self.openChat = openChat
    }

    public var body: some View {
        HerSectionView(section: section, workspace: workspace, doors: doors)
            .modifier(ActsOnWork(model: model, actions: model.actions, passwordAsk: $passwordAsk))
            .modifier(PasswordCardPresentation(model: model.actions, ask: $passwordAsk))
            .environment(\.findsFileInChat) { [weak chat = model.chat, openChat] file in
                guard let chat, let messageId = chat.messageId(showingFile: file.fileId, in: file.threadId) else { return nil }
                return {
                    chat.reveal(messageId: messageId, in: file.threadId)
                    openChat()
                }
            }
            .opensPhoneCalls(.through(model))
    }
}
#endif
