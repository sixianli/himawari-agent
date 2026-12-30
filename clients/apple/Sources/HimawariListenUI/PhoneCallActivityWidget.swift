#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
import HimawariCore
import HimawariDesign
import SwiftUI
import WidgetKit

public struct PhoneCallActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: PhoneCallAttributes.self) { context in
            card(context)
                .activityBackgroundTint(Color.hmSurface)
                .activitySystemActionForegroundColor(Color.hmText)
                .widgetURL(PhoneCallLink.url(context.attributes.opening))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    card(context)
                        .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                HimawariIslandLabel(context.attributes.shop)
            } compactTrailing: {
                trailing(shown(context))
                    .font(.caption)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
                    .lineLimit(1)
                    .frame(maxWidth: DesignTokens.Chat.liveActivityIslandTrailing)
                    .environment(\.colorScheme, .dark)
            } minimal: {
                SunflowerMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
            .widgetURL(PhoneCallLink.url(context.attributes.opening))
        }
    }

    private func shown(_ context: ActivityViewContext<PhoneCallAttributes>) -> PhoneCallLiveState {
        context.isStale ? PhoneCallLiveState(phase: .over, talkingSince: nil) : context.state
    }

    private func card(_ context: ActivityViewContext<PhoneCallAttributes>) -> some View {
        PhoneCallCard(shop: context.attributes.shop, state: shown(context)) { icon in
            Button(intent: HangUpPhoneCallIntent(callId: context.attributes.callId)) { icon }
        }
    }

    @ViewBuilder
    private func trailing(_ state: PhoneCallLiveState) -> some View {
        if let startedAt = state.startedAt {
            ListenElapsedText(startedAt: startedAt)
        } else {
            Text(verbatim: state.phase.shortText)
        }
    }
}
#endif
