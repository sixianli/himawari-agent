#if DEBUG
import HimawariCore
import HimawariDesign
import HimawariListenUI
import SwiftUI

struct DemoPhoneAppLockScreen: View {
    var body: some View {
        LockScreenBackdrop {
            VStack(spacing: DesignTokens.Size.rowGap) {
                card(PhoneErrandLiveState(.watching, "正在找 5 块以下的美式"))
                card(PhoneErrandLiveState(.done, "乙店冰美式 4.3 元，最便宜"))
                card(PhoneErrandLiveState(.yours, "乙店冰美式，中杯，4.3 元，到店自取"))
                card(PhoneErrandLiveState(.stopped, PhoneErrandWords.because(.boardGone)))
                card(PhoneErrandLiveState(.resting, PhoneErrandWords.resting))
            }
        }
    }

    private func card(_ state: PhoneErrandLiveState) -> some View {
        PhoneErrandCard(state: state) { word in
            Button {} label: { word }
        }
        .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }
}
#endif
