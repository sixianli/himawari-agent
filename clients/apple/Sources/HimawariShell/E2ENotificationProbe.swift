#if os(iOS)
import Foundation
import HimawariCore
@preconcurrency import UserNotifications

enum E2ENotificationProbe {
    static let environmentKey = "HIMAWARI_E2E_LOCAL_NOTIFICATION"

    static func scheduleIfRequested() {
        guard let asked = ProcessInfo.processInfo.environment[environmentKey] else { return }
        let sent = (try? JSONSerialization.jsonObject(with: Data(asked.utf8))) as? [String: Any]
        let userInfo = sent ?? ["himawari": ["v": 1, "kind": "device_signed_in", "landing": ["to": "device", "deviceId": "e2e"]]]
        let wait: TimeInterval = sent == nil ? 2 : 8
        nonisolated(unsafe) let carried = userInfo
        let center = UNUserNotificationCenter.current()
        Task {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            let content = UNMutableNotificationContent()
            content.title = "Himawari E2E"
            content.body = "e2e-notification-tap"
            content.categoryIdentifier = HimawariPush.plainCategory
            content.userInfo = carried
            let request = UNNotificationRequest(
                identifier: "e2e.notification-tap",
                content: content,
                trigger: UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false)
            )
            try? await center.add(request)
        }
    }
}
#endif
