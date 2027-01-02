#if DEBUG && os(iOS)
import HimawariCore
import HimawariListenUI
import SwiftUI
import UIKit

struct DemoPhoneAtWork<Page: View>: View {
    private static var saysTheStepFor: Duration { .seconds(8) }

    @ViewBuilder let page: Page
    @State private var opened = "waiting"

    var body: some View {
        page
            .background { Text(verbatim: opened).accessibilityIdentifier("errand.card.opened") }
            .task { opened = await PhoneErrandActivities.begin(app: "示例外卖", PhoneErrandWords.waking, until: .distantFuture, inFront: true).told }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
                let awake = UIApplication.shared.beginBackgroundTask()
                Task {
                    await PhoneErrandActivities.tell("正在找 5 块以下的美式", watching: true)
                    try? await Task.sleep(for: Self.saysTheStepFor)
                    _ = await PhoneErrandActivities.finish(PhoneErrandLiveState(.done, "乙店冰美式 4.3 元，最便宜"))
                    try? await Task.sleep(for: Self.saysTheStepFor)
                    await PhoneErrandActivities.rest()
                    UIApplication.shared.endBackgroundTask(awake)
                }
            }
    }
}
#endif
