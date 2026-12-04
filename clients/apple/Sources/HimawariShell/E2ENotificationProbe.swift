#if os(iOS)
import Foundation
import HimawariCore
@preconcurrency import UserNotifications

enum E2ENotificationProbe {
    static let environmentKey = "HIMAWARI_E2E_LOCAL_NOTIFICATION"

    static func scheduleIfRequested() {
        guard ProcessInfo.processInfo.environment[environmentKey] == "1" else { return }
        let center = UNUserNotificationCenter.current()
        Task {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            let content = UNMutableNotificationContent()
            content.title = "Himawari E2E"
            content.body = "e2e-notification-tap"
            content.categoryIdentifier = HimawariPush.plainCategory
            content.userInfo = ["himawari": ["v": 1, "kind": HimawariPush.deviceSignedInKind, "deviceId": "e2e"]]
            let request = UNNotificationRequest(
                identifier: "e2e.notification-tap",
                content: content,
                trigger: UNTimeIntervalNotificationTrigger(timeInterval: 2, repeats: false)
            )
            try? await center.add(request)
        }
    }
}
#endif
