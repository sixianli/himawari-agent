#if DEBUG
import HimawariCore
import HimawariDesign
import HimawariListenUI
import SwiftUI

struct DemoPhoneLockScreen: View {
    let clock: Date

    var body: some View {
        LockScreenBackdrop(clock: clock) {
            VStack(spacing: DesignTokens.Size.rowGap) {
                card(.talking)
                card(.asking)
                card(.over)
            }
        }
    }

    private func card(_ phase: PhoneCallLiveState.Phase) -> some View {
        PhoneCallCard(shop: "鮨みなと", state: PhoneCallLiveState(phase: phase, talkingSince: Int(clock.timeIntervalSince1970) - 84), now: clock) { icon in
            Button {} label: { icon }
        }
        .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }
}
#endif
