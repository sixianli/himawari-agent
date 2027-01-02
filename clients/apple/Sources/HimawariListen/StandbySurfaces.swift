#if os(iOS)
import ActivityKit
import Foundation
import HimawariCore
import HimawariListenUI
import Observation
@preconcurrency import UserNotifications

@MainActor
final class StandbyNotices {
    nonisolated static let category = "standby.stopped"
    nonisolated static let resumeAction = "standby.resume"
    private static let id = "standby.stopped"

    private let center = UNUserNotificationCenter.current()

    func prepare() async {
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
    }

    func warn(_ trouble: StandbyTrouble, after seconds: TimeInterval) {
        let content = UNMutableNotificationContent()
        content.title = StandbyText.stopped
        content.body = trouble == .microphone ? StandbyText.again : StandbyLiveState.reason(trouble)
        content.categoryIdentifier = Self.category
        content.interruptionLevel = .active
        let trigger = seconds > 0 ? UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false) : nil
        center.add(UNNotificationRequest(identifier: Self.id, content: content, trigger: trigger))
    }

    func takeBack() {
        center.removePendingNotificationRequests(withIdentifiers: [Self.id])
        center.removeDeliveredNotifications(withIdentifiers: [Self.id])
    }
}

@MainActor
public final class StandbyLockScreen {
    private static let refreshedEvery: TimeInterval = 7 * 3_600

    private var startedAt: Date?
    private var shown: StandbyLiveState?
    private var watching: Task<Void, Never>?

    public init(_ state: @escaping @MainActor @Sendable () -> StandbyLiveState?) {
        let states = Observations { state() }
        watching = Task { [weak self] in
            for await state in states { await self?.show(state) }
        }
    }

    deinit { watching?.cancel() }

    public func stayFresh() async { await show(shown) }

    public func cameForward() async {
        guard let startedAt, Date().timeIntervalSince(startedAt) > Self.refreshedEvery else { return await show(shown) }
        await Self.end()
        await show(shown)
    }

    private func show(_ state: StandbyLiveState?) async {
        shown = state
        guard let state else { return await Self.end() }
        let stale = Date().addingTimeInterval(StandbyController.aliveLasts)
        if await Self.update(state, staleAt: stale) { return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        startedAt = Date()
        _ = try? Activity.request(attributes: StandbyAttributes(), content: ActivityContent(state: state, staleDate: stale))
    }

    private nonisolated static func update(_ state: StandbyLiveState, staleAt: Date) async -> Bool {
        let living = Activity<StandbyAttributes>.activities.filter { [.active, .stale].contains($0.activityState) }
        guard let activity = living.first else { return false }
        await activity.update(ActivityContent(state: state, staleDate: staleAt))
        return true
    }

    private nonisolated static func end() async {
        for activity in Activity<StandbyAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }
}
#endif
