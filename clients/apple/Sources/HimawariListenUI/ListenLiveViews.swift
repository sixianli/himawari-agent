import HimawariCore
import HimawariDesign
import SwiftUI

public struct ListenElapsedText: View {
    private let startedAt: Date
    private let now: Date?

    public init(startedAt: Date, now: Date? = nil) {
        self.startedAt = startedAt
        self.now = now
    }

    public var body: some View {
        if let now {
            Text(Self.clock(now.timeIntervalSince(startedAt)))
        } else {
            Text(timerInterval: startedAt...Date.distantFuture, countsDown: false, showsHours: false)
        }
    }

    public static func clock(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        return Duration.seconds(total).formatted(.time(pattern: total >= 3600 ? .hourMinuteSecond : .minuteSecond))
    }
}

public struct ListenLockBanner: View {
    private let state: ListenLiveState
    private let now: Date?
    private let pause: AnyView
    private let stop: AnyView

    public init<Pause: View, Stop: View>(state: ListenLiveState, now: Date? = nil, @ViewBuilder pause: (Text) -> Pause, @ViewBuilder stop: (Text) -> Stop) {
        self.state = state
        self.now = now
        self.pause = AnyView(pause(Text(L.text("live.pause"))).prominentButton(.secondaryOn(.hmSurface)).controlSize(.large))
        self.stop = AnyView(stop(Text(L.text("live.stop"))).prominentButton(.bordered).controlSize(.large))
    }

    public var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DesignTokens.Size.rowGap) {
                heading
                pause
                stop
            }
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                heading
                HStack(spacing: DesignTokens.Size.rowGap) {
                    pause
                    stop
                }
            }
        }
        .liveActivityCard(largestText: .xxxLarge)
    }

    private var heading: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            LookMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(L.text(state.phase == .paused ? "live.paused" : "live.listening"))
                    .font(.headline)
                    .foregroundStyle(Color.hmText)
                subtitle
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var subtitle: some View {
        if let now {
            Text("\(ListenText.source(state.route)) · \(ListenText.elapsed(now.timeIntervalSince(state.startedAt)))")
        } else {
            HStack(spacing: 0) {
                Text("\(ListenText.source(state.route)) · ")
                ListenElapsedText(startedAt: state.startedAt)
            }
        }
    }
}

public struct ListenStoppedView: View {
    public init() {}

    public var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            LookMark()
                .frame(width: DesignTokens.IconSize.listRow, height: DesignTokens.IconSize.listRow)
                .accessibilityHidden(true)
            Text(L.text("live.stopped"))
                .font(.headline)
                .foregroundStyle(Color.hmText)
            Spacer(minLength: 0)
        }
        .liveActivityCard()
    }
}
