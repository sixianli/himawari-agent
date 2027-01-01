#if os(iOS)
import Foundation
import HimawariCore
import HimawariListen
import HimawariManage
import Observation
@preconcurrency import UserNotifications

struct PushedPlace: Equatable, Sendable {
    let words: PushLanding.Words
    let threadId: String?
    let projectId: String?
    private let id = UUID()

    init(words: PushLanding.Words, threadId: String?, projectId: String?) {
        self.words = words
        self.threadId = threadId
        self.projectId = projectId
    }
}

struct PushedPlaceKey: Equatable, Sendable {
    let place: PushedPlace?
    let mainThreadId: String?
}

@MainActor
@Observable
public final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    public static let shared = NotificationRouter()

    @ObservationIgnored var transport: DeviceAPI?
    @ObservationIgnored var mainChatOnScreen = false
    @ObservationIgnored var waitingCountChanged: (() -> Void)?
    var opening: HerOpening?
    var pushed: PushedPlace?
    var agentGrantRequested = false
    var vaultRequested = false

    private static let approveAction = HimawariPush.ActionKind.approve.rawValue
    private static let denyAction = HimawariPush.ActionKind.deny.rawValue

    public func install() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(ListenNotificationRouting.categories.union(Self.himawariCategories))
    }

    private static var himawariCategories: Set<UNNotificationCategory> {
        [
            UNNotificationCategory(
                identifier: HimawariPush.actionsCategory,
                actions: [
                    UNNotificationAction(identifier: approveAction, title: L.text("push.approve"), options: [.authenticationRequired, .foreground]),
                    UNNotificationAction(identifier: denyAction, title: L.text("push.deny"), options: [.authenticationRequired, .destructive]),
                ],
                intentIdentifiers: []
            ),
            UNNotificationCategory(identifier: HimawariPush.plainCategory, actions: [], intentIdentifiers: []),
            UNNotificationCategory(
                identifier: HimawariPush.vaultCodeCategory,
                actions: [
                    UNTextInputNotificationAction(
                        identifier: HimawariPush.vaultCodeAction,
                        title: L.text("push.vaultCode.enter"),
                        options: [.authenticationRequired],
                        textInputButtonTitle: L.text("push.vaultCode.fill"),
                        textInputPlaceholder: L.text("push.vaultCode.placeholder")
                    ),
                ],
                intentIdentifiers: []
            ),
        ]
    }

    nonisolated static func onlyBadge(title: String, body: String, badge: NSNumber?) -> Bool {
        badge != nil && title.isEmpty && body.isEmpty
    }

    nonisolated static func presentation(category: String, push: HimawariPush?, mainChatOnScreen: Bool) -> UNNotificationPresentationOptions {
        if ListenNotificationRouting.handles(category: category) { return [.banner, .sound] }
        guard let push else { return [.banner, .list, .sound] }
        return mainChatOnScreen && push.landing?.isAlreadyOnScreenInTheMainChat == true ? [] : [.banner, .list, .sound]
    }

    public nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        nonisolated(unsafe) let notification = notification
        Task { @MainActor in
            completionHandler(self.presentation(for: notification))
        }
    }

    public nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        nonisolated(unsafe) let response = response
        Task { @MainActor in
            await self.respond(to: response)
            completionHandler()
        }
    }

    private func presentation(for notification: UNNotification) -> UNNotificationPresentationOptions {
        let content = notification.request.content
        if content.badge != nil { waitingCountChanged?() }
        if Self.onlyBadge(title: content.title, body: content.body, badge: content.badge) { return [.badge] }
        let push = HimawariPush(userInfo: content.userInfo)
        if push?.kind == HimawariPush.agentGrantKind { agentGrantRequested = true }
        return Self.presentation(category: content.categoryIdentifier, push: push, mainChatOnScreen: mainChatOnScreen)
    }

    private func respond(to response: UNNotificationResponse) async {
        let content = response.notification.request.content
        let category = content.categoryIdentifier
        let actionIdentifier = response.actionIdentifier
        if ListenNotificationRouting.handles(category: category) {
            await ListenNotificationRouting.respond(category: category, actionIdentifier: actionIdentifier)
            return
        }
        guard let push = HimawariPush(userInfo: content.userInfo) else { return }
        if let typed = (response as? UNTextInputNotificationResponse)?.userText {
            await handleCode(typed, in: push)
            return
        }
        await handle(push: push, actionIdentifier: actionIdentifier)
    }

    private func handleCode(_ typed: String, in push: HimawariPush) async {
        guard let api = transport else {
            vaultRequested = true
            return
        }
        if await VaultCodePushReply(transport: api).typed(typed, in: push) == .openApp { vaultRequested = true }
    }

    private func handle(push: HimawariPush, actionIdentifier: String) async {
        guard let kind = HimawariPush.ActionKind(rawValue: actionIdentifier) else {
            if let landing = push.landing { land(on: landing) }
            return
        }
        guard let transport else {
            opening = Self.approvals(push)
            return
        }
        let outcome = (try? await ApprovalPushReply(transport: transport).tap(kind, in: push)) ?? .openApp
        if outcome == .openApp { opening = Self.approvals(push) }
    }

    private func land(on landing: PushLanding) {
        switch landing {
        case let .chat(words, threadId, projectId): pushed = PushedPlace(words: words, threadId: threadId, projectId: projectId)
        case let .approval(approvalRequestId): opening = HerOpening(.approvals(approvalId: approvalRequestId))
        case .tasks: opening = HerOpening(.tasks)
        case let .device(deviceId): opening = HerOpening(.devices(highlighted: deviceId))
        case .dataExport: opening = HerOpening(.dataExport)
        case .vault: vaultRequested = true
        case .agentGrant: agentGrantRequested = true
        case .deviceAction: break
        }
    }

    private static func approvals(_ push: HimawariPush) -> HerOpening {
        HerOpening(.approvals(approvalId: push.approvalRequestId))
    }
}
#endif
