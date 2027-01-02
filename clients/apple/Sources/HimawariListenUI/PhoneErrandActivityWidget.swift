#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
import HimawariCore
import HimawariDesign
import SwiftUI
import WidgetKit

public struct PhoneErrandActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: PhoneErrandAttributes.self) { context in
            card(context)
                .activityBackgroundTint(Color.hmSurface)
                .activitySystemActionForegroundColor(Color.hmText)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    card(context)
                        .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                HimawariIslandLabel(shown(context).phase.short)
            } compactTrailing: {
                Text(verbatim: shown(context).line)
                    .font(.caption)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
                    .frame(maxWidth: DesignTokens.Chat.liveActivityIslandTrailing)
                    .environment(\.colorScheme, .dark)
            } minimal: {
                LookMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
        }
    }

    private func shown(_ context: ActivityViewContext<PhoneErrandAttributes>) -> PhoneErrandLiveState {
        context.isStale && context.state.phase == .working ? PhoneErrandLiveState(.stopped, PhoneErrandWords.because(.outOfTime)) : context.state
    }

    private func card(_ context: ActivityViewContext<PhoneErrandAttributes>) -> some View {
        PhoneErrandCard(state: shown(context)) { word in
            Button(intent: StopPhoneErrandIntent()) { word }
        }
    }
}
#endif
