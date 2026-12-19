#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
import HimawariCore
import HimawariDesign
import SwiftUI
import WidgetKit

public struct ListenActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: ListenActivityAttributes.self) { context in
            Group {
                if context.isStale {
                    ListenStoppedView()
                } else {
                    ListenActivityLockView(state: context.state)
                }
            }
                .activityBackgroundTint(Color.hmSurface)
                .activitySystemActionForegroundColor(Color.hmText)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    Group {
                        if context.isStale {
                            ListenStoppedView()
                        } else {
                            ListenActivityLockView(state: context.state)
                        }
                    }
                    .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                HimawariIslandLabel(context.isStale ? L.text("live.stopped") : ListenActivityLockView.title(context.state))
            } compactTrailing: {
                if !context.isStale {
                    ListenElapsedText(startedAt: context.state.startedAt)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .frame(maxWidth: DesignTokens.Chat.liveActivityIslandTrailing)
                }
            } minimal: {
                SunflowerMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
        }
    }
}

struct ListenStoppedView: View {
    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            SunflowerMark()
                .frame(width: DesignTokens.IconSize.listRow, height: DesignTokens.IconSize.listRow)
                .accessibilityHidden(true)
            Text(L.text("live.stopped"))
                .font(.headline)
                .foregroundStyle(Color.hmText)
            Spacer(minLength: 0)
        }
        .padding(DesignTokens.Size.cardPaddingX)
    }
}

struct ListenActivityLockView: View {
    let state: ListenLiveState

    static func title(_ state: ListenLiveState) -> String {
        switch state.phase {
        case .listening: L.text("live.listening")
        case .paused: L.text("live.paused")
        case .calling: L.text("live.calling")
        case .asking: L.text("live.ask")
        }
    }

    var body: some View {
        switch state.phase {
        case .listening:
            ListenLockBanner(state: state) { label in
                Button(intent: PauseListeningIntent()) { label }
            } stop: { label in
                Button(intent: StopListeningIntent()) { label }
            }
        case .paused:
            ListenLockBanner(state: state) { _ in
                Button(intent: ResumeListeningIntent()) { Text(L.text("notice.continue")) }
            } stop: { label in
                Button(intent: StopListeningIntent()) { label }
            }
        case .calling:
            ListenCallPanel(state: state, levels: VoiceLevels.resting)
        case .asking:
            ListenAskPanel(state: state) { label in
                Button(intent: NotMeIntent()) { label }
            } itsMe: { label in
                Button(intent: ItsMeIntent()) { label }
            }
        }
    }
}
#endif
