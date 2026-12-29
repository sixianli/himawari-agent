#if canImport(UIKit)
import HimawariCore
import HimawariListenUI
import HimawariManage
#if os(iOS)
import HimawariFiles
import HimawariPhotos
#endif
import HimawariSenses
import HimawariShare
import UIKit

@MainActor
public enum PushBridge {
    public static var sync: PushTokenSync?
}

public final class HimawariAppDelegate: NSObject, UIApplicationDelegate {
    public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        AppLaunchClock.processLaunched(inForeground: application.applicationState != .background)
        MainThreadWatch.start()
        NotificationRouter.shared.install()
        #if os(iOS)
        HealthWake.install()
        PhotoReadingTask.install()
        FileReadingTask.install()
        E2ENotificationProbe.scheduleIfRequested()
        #endif
        _ = AppModel.launched
        return true
    }

    public func applicationWillTerminate(_ application: UIApplication) {
        #if canImport(ActivityKit) && os(iOS)
        ListenActivities.endAllBeforeExit()
        #endif
    }

    public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard let sync = PushBridge.sync else { return }
        Task { await sync.tokenArrived(deviceToken) }
    }

    public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    public func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        nonisolated(unsafe) let finish = completionHandler
        if !HandoverDelivery.woken(for: identifier, finished: { finish() }) { completionHandler() }
    }

    public func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        guard let id = SilentWithdrawPush.notificationId(in: userInfo) else {
            completionHandler(.noData)
            return
        }
        nonisolated(unsafe) let finish = completionHandler
        Task {
            await NotificationSettler(center: SystemDeliveredNotifications()).withdraw(notificationId: id)
            finish(.newData)
        }
    }
}
#endif
