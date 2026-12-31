#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
import HimawariCore
import HimawariDesign
import SwiftUI
import WidgetKit

public struct VoiceCallActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: VoiceCallAttributes.self) { context in
            VoiceCallActivityCard(state: context.isStale ? nil : context.state)
                .activityBackgroundTint(Color.hmSurface)
                .activitySystemActionForegroundColor(Color.hmText)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    VoiceCallActivityCard(state: context.isStale ? nil : context.state)
                        .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                HimawariIslandLabel(context.isStale ? L.text("live.call.ended") : context.state.shortText)
            } compactTrailing: {
                if !context.isStale {
                    ListenElapsedText(startedAt: context.state.startedAt)
                        .font(.caption)
                        .foregroundStyle(Color.hmMuted)
                        .monospacedDigit()
                        .frame(maxWidth: DesignTokens.Chat.liveActivityIslandTrailing)
                        .environment(\.colorScheme, .dark)
                }
            } minimal: {
                SunflowerMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
        }
    }
}

struct VoiceCallActivityCard: View {
    let state: VoiceCallLiveState?

    var body: some View {
        if let state, state.seesScreen {
            VoiceScreenCard(startedAt: state.startedAt) { word in
                Button(intent: StopShowingScreenIntent()) { word }
            } end: { word in
                Button(intent: EndVoiceCallIntent()) { word }
            }
        } else if let state {
            VoiceCallCard(state: state) { icon in
                if state.muted {
                    Button(intent: UnmuteVoiceCallIntent()) { icon }
                } else {
                    Button(intent: MuteVoiceCallIntent()) { icon }
                }
            } end: { icon in
                Button(intent: EndVoiceCallIntent()) { icon }
            }
        } else {
            VoiceCallHeading(state: nil)
                .padding(DesignTokens.Size.cardPaddingX)
        }
    }
}
#endif
