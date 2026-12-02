#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import HimawariCore
import HimawariDesign
import SwiftUI
import WidgetKit

public struct BackgroundWorkActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: BackgroundWorkAttributes.self) { context in
            BackgroundWorkActivityCard(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(Color.hmGlass)
                .activitySystemActionForegroundColor(Color.hmText)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    BackgroundWorkActivityCard(attributes: context.attributes, state: context.state)
                        .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                HimawariIslandLabel(context.attributes.shownTitle)
            } compactTrailing: {
                if let progress = context.state.progress {
                    Text(progress)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .lineLimit(1)
                }
            } minimal: {
                SunflowerMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
        }
    }
}

struct BackgroundWorkActivityCard: View {
    let attributes: BackgroundWorkAttributes
    let state: BackgroundWorkLiveState

    var body: some View {
        HimawariActivityCard(title: attributes.shownTitle, subtitle: state.detail) {
            if let progress = state.progress {
                Text(progress)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
        }
    }
}
#endif
