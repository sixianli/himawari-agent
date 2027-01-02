#if DEBUG
import HimawariCore
import HimawariDesign
import HimawariListenUI
import SwiftUI

struct DemoPhoneAppTinyIsland: View {
    private static let states = [
        PhoneErrandLiveState(.working, "正在叫醒"),
        PhoneErrandLiveState(.watching, "正在找 5 块以下的美式", step: 3),
        PhoneErrandLiveState(.watching, "正在进结算页", step: 12),
        PhoneErrandLiveState(.yours, "乙店冰美式，中杯，4.3 元"),
        PhoneErrandLiveState(.done, "乙店冰美式 4.3 元，最便宜"),
        PhoneErrandLiveState(.stopped, PhoneErrandWords.because(.boardGone)),
        PhoneErrandLiveState(.resting, PhoneErrandWords.resting),
    ]

    var body: some View {
        LockScreenBackdrop {
            VStack(spacing: DesignTokens.Size.rowGap) {
                ForEach(Self.states, id: \.self) { state in
                    PhoneErrandTinyIsland(state: state)
                        .frame(width: DesignTokens.Chat.liveActivityIslandCircle, height: DesignTokens.Chat.liveActivityIslandCircle)
                        .background(Color.hmBackground, in: Circle())
                        .environment(\.colorScheme, .dark)
                }
            }
        }
    }
}
#endif
