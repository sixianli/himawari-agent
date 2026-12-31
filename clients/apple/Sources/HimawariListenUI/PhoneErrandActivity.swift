import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
#endif

@MainActor
public final class PhoneErrandCommandCenter {
    public static let shared = PhoneErrandCommandCenter()

    public var stop: (@MainActor () async -> Void)?

    public init() {}

    public func performStop() async {
        await stop?()
        #if canImport(ActivityKit) && os(iOS)
        await PhoneErrandActivities.endAll()
        #endif
    }
}

public struct PhoneErrandCard<Stop: View>: View {
    private let app: String
    private let state: PhoneErrandLiveState?
    private let now: Date?
    private let stop: Stop

    public init(app: String, state: PhoneErrandLiveState?, now: Date? = nil, @ViewBuilder stop: (Text) -> Stop) {
        self.app = app
        self.state = state
        self.now = now
        self.stop = stop(Text(L.text("live.errand.stop")))
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            SunflowerMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(L.text(state == nil ? "live.errand.over" : "live.errand.working"))
                    .font(.headline)
                    .foregroundStyle(Color.hmText)
                detail
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if state != nil {
                stop
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .tint(Color.hmText)
                    .controlSize(.large)
                    .accessibilityIdentifier("errand.card.stop")
            }
        }
        .padding(DesignTokens.Size.cardPaddingX)
    }

    @ViewBuilder
    private var detail: some View {
        if let state {
            HStack(spacing: 0) {
                Text(verbatim: "\(app) · ")
                    .lineLimit(1)
                ListenElapsedText(startedAt: state.startedAt, now: now)
            }
        } else {
            Text(verbatim: app)
                .lineLimit(1)
        }
    }
}

#if canImport(ActivityKit) && os(iOS)
public struct PhoneErrandAttributes: ActivityAttributes {
    public typealias ContentState = PhoneErrandLiveState

    public var app: String

    public init(app: String) {
        self.app = app
    }
}

public enum PhoneErrandActivities {
    public static func begin(app: String, at moment: Date, until: Date) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let content = ActivityContent(state: PhoneErrandLiveState(startedAt: moment), staleDate: until)
        _ = try? Activity.request(attributes: PhoneErrandAttributes(app: app), content: content)
    }

    public static func endAll() async {
        for activity in Activity<PhoneErrandAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
}

public struct StopPhoneErrandIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Stop using the phone"
    public static let isDiscoverable = false

    public init() {}

    public func perform() async throws -> some IntentResult {
        await PhoneErrandCommandCenter.shared.performStop()
        return .result()
    }
}
#endif
