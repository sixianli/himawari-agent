#if DEBUG
import HimawariCore
import HimawariDesign
import HimawariListenUI
import SwiftUI

struct DemoPhoneAppLockScreen: View {
    let clock: Date

    var body: some View {
        LockScreenBackdrop(clock: clock) {
            VStack(spacing: DesignTokens.Size.rowGap) {
                card(PhoneErrandLiveState(startedAt: clock.addingTimeInterval(-24)))
                card(nil)
            }
        }
    }

    private func card(_ state: PhoneErrandLiveState?) -> some View {
        PhoneErrandCard(app: "设置", state: state, now: clock) { word in
            Button {} label: { word }
        }
        .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }
}
#endif
