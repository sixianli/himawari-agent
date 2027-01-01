#if os(iOS)
import Foundation
import HimawariCore
@preconcurrency import UserNotifications

enum E2ENotificationProbe {
    static let environmentKey = "HIMAWARI_E2E_LOCAL_NOTIFICATION"

    static let changesKey = "HIMAWARI_E2E_NOTICE_CHANGES"

    private struct Change: Decodable {
        let afterSeconds: Double
        let push: String
    }

    static func scheduleIfRequested() {
        showChangesIfRequested()
        guard let asked = ProcessInfo.processInfo.environment[environmentKey] else { return }
        let sent = (try? JSONSerialization.jsonObject(with: Data(asked.utf8))) as? [String: Any]
        let userInfo = sent ?? ["himawari": ["v": 1, "kind": "device_signed_in", "landing": ["to": "device", "deviceId": "e2e"]]]
        let waitsForACoveredChat = sent != nil
        nonisolated(unsafe) let carried = userInfo
        let center = UNUserNotificationCenter.current()
        Task {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            if waitsForACoveredChat { await untilTheMainChatIsCovered() }
            let content = UNMutableNotificationContent()
            content.title = "Himawari E2E"
            content.body = "e2e-notification-tap"
            content.categoryIdentifier = HimawariPush.plainCategory
            content.userInfo = carried
            let request = UNNotificationRequest(
                identifier: "e2e.notification-tap",
                content: content,
                trigger: UNTimeIntervalNotificationTrigger(timeInterval: 2, repeats: false)
            )
            try? await center.add(request)
        }
    }

    private static func showChangesIfRequested() {
        guard let asked = ProcessInfo.processInfo.environment[changesKey],
            let changes = try? JSONDecoder().decode([Change].self, from: Data(asked.utf8))
        else { return }
        let center = UNUserNotificationCenter.current()
        Task {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            await untilTheMainChatIsCovered()
            for change in changes {
                try? await Task.sleep(for: .seconds(change.afterSeconds))
                guard let request = asApplePutsItUp(change.push) else { continue }
                try? await center.add(request)
            }
        }
    }

    private static func asApplePutsItUp(_ push: String) -> UNNotificationRequest? {
        guard let userInfo = (try? JSONSerialization.jsonObject(with: Data(push.utf8))) as? [String: Any],
            let aps = userInfo["aps"] as? [String: Any],
            let alert = aps["alert"] as? [String: Any],
            let himawari = userInfo["himawari"] as? [String: Any],
            let collapseId = himawari["tag"] as? String
        else { return nil }
        let content = UNMutableNotificationContent()
        content.title = alert["title"] as? String ?? ""
        content.body = alert["body"] as? String ?? ""
        content.sound = aps["sound"] == nil ? nil : .default
        content.interruptionLevel = aps["interruption-level"] as? String == "passive" ? .passive : .active
        content.categoryIdentifier = aps["category"] as? String ?? ""
        content.userInfo = userInfo
        return UNNotificationRequest(identifier: collapseId, content: content, trigger: nil)
    }

    @MainActor
    private static func untilTheMainChatIsCovered() async {
        for onScreen in [true, false] {
            while NotificationRouter.shared.mainChatOnScreen != onScreen {
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }
}
#endif
