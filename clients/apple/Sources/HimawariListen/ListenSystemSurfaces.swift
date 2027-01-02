#if os(iOS)
import ActivityKit
import Foundation
import HimawariCore
import HimawariListenUI
@preconcurrency import UserNotifications

@MainActor
final class ListenActivityController {
    private var current: Activity<ListenActivityAttributes>?

    func start(state: ListenLiveState) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        ListenActivities.endExisting()
        current = try? Activity.request(attributes: ListenActivityAttributes(), content: Self.content(state))
    }

    func update(_ state: ListenLiveState) {
        guard let id = current?.id else { return }
        Task { await Self.update(id: id, state: state) }
    }

    func end() {
        current = nil
        ListenActivities.endExisting()
    }

    private nonisolated static func content(_ state: ListenLiveState) -> ActivityContent<ListenLiveState> {
        ActivityContent(state: state, staleDate: ListenActivityLifetime.staleDate(after: Date()))
    }

    private nonisolated static func update(id: String, state: ListenLiveState) async {
        guard let activity = Activity<ListenActivityAttributes>.activities.first(where: { $0.id == id }) else { return }
        await activity.update(content(state))
    }
}

public enum ListenNotificationRouting {
    public static var categories: Set<UNNotificationCategory> {
        [
            UNNotificationCategory(
                identifier: ListenNotifications.pausedCategory,
                actions: [UNNotificationAction(identifier: ListenNotifications.continueAction, title: ListenNoticeText.continueAction, options: [.foreground])],
                intentIdentifiers: []
            ),
            UNNotificationCategory(
                identifier: StandbyNotices.category,
                actions: [UNNotificationAction(identifier: StandbyNotices.resumeAction, title: StandbyText.resume, options: [.foreground])],
                intentIdentifiers: []
            ),
            UNNotificationCategory(identifier: ListenNotifications.noticeCategory, actions: [], intentIdentifiers: []),
        ]
    }

    public static func handles(category: String) -> Bool {
        [ListenNotifications.pausedCategory, ListenNotifications.noticeCategory, StandbyNotices.category].contains(category)
    }

    public static func respond(category: String, actionIdentifier: String) async {
        if category == StandbyNotices.category { return await StandbyCommandCenter.shared.resume() }
        let command: ListenCommand? = switch (category, actionIdentifier) {
        case (ListenNotifications.pausedCategory, _): .resume
        default: nil
        }
        guard let command else { return }
        await ListenCommandCenter.shared.perform(command)
    }
}

@MainActor
final class ListenNotifications {
    nonisolated static let pausedCategory = "listen.paused"
    nonisolated static let noticeCategory = "listen.notice"
    nonisolated static let continueAction = "listen.continue"
    static let pauseEndedId = "listen.pauseEnded"

    private let center = UNUserNotificationCenter.current()

    func prepare() async {
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
        center.removePendingNotificationRequests(withIdentifiers: [Self.pauseEndedId])
    }

    func post(_ notice: ListeningNotice, policy: ListeningPolicy, now: Date) {
        let text = ListenNoticeText.of(notice, policy: policy, now: now)
        let category = notice == .pausedTapToContinue ? Self.pausedCategory : Self.noticeCategory
        deliver(id: "listen.\(UUID().uuidString)", title: text.title, body: text.body, category: category, at: nil)
    }

    func schedulePauseEnded(at date: Date) {
        let text = ListenNoticeText.pauseHourEnded
        deliver(id: Self.pauseEndedId, title: text.title, body: text.body, category: Self.pausedCategory, at: date)
    }

    private func deliver(id: String, title: String, body: String, category: String, at date: Date?) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.categoryIdentifier = category
        content.interruptionLevel = .active
        let trigger = date.map { UNTimeIntervalNotificationTrigger(timeInterval: max(1, $0.timeIntervalSinceNow), repeats: false) }
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
    }
}
#endif
