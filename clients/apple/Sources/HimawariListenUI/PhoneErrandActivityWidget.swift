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
                HimawariIslandLabel(L.text(context.isStale ? "live.errand.over" : "live.errand.working"))
            } compactTrailing: {
                if !context.isStale {
                    Text(L.text("live.errand.stop"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.hmText)
                        .environment(\.colorScheme, .dark)
                }
            } minimal: {
                SunflowerMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
        }
    }

    private func card(_ context: ActivityViewContext<PhoneErrandAttributes>) -> some View {
        PhoneErrandCard(app: context.attributes.app, state: context.isStale ? nil : context.state) { word in
            Button(intent: StopPhoneErrandIntent()) { word }
        }
    }
}
#endif
