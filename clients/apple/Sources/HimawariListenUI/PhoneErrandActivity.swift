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
        if let stop { return await stop() }
        #if canImport(ActivityKit) && os(iOS)
        await PhoneErrandActivities.endAll()
        #endif
    }
}

public struct PhoneErrandCard<Stop: View>: View {
    private let state: PhoneErrandLiveState
    private let stop: Stop

    public init(state: PhoneErrandLiveState, @ViewBuilder stop: (Text) -> Stop) {
        self.state = state
        self.stop = stop(Text(L.text("live.errand.stop")))
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            LookMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(state.phase.title)
                    .font(.headline)
                    .foregroundStyle(Color.hmText)
                if !state.line.isEmpty {
                    Text(verbatim: state.line)
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if state.phase == .working {
                stop
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .tint(Color.hmText)
                    .controlSize(.large)
                    .accessibilityIdentifier("errand.card.stop")
            }
        }
        .liveActivityCard()
    }
}

extension PhoneErrandLiveState.Phase {
    public var title: String {
        switch self {
        case .working: L.text("live.errand.working")
        case .done: L.text("live.errand.done")
        case .stopped: L.text("live.errand.stopped")
        }
    }

    var short: String {
        switch self {
        case .working: L.text("live.errand.short.working")
        case .done: L.text("live.errand.short.done")
        case .stopped: L.text("live.errand.short.stopped")
        }
    }
}

public enum PhoneErrandWords {
    public static var waking: String { L.text("live.errand.step.waking") }
    public static var aiming: String { L.text("live.errand.step.aiming") }
    public static var share: String { L.text("live.errand.step.share") }
    public static func opening(_ app: String) -> String { L.format("live.errand.step.opening", app) }

    public static func because(_ end: PhoneErrandEnd) -> String {
        switch end {
        case .finished: ""
        case .ownerStopped: L.text("live.errand.end.youStopped")
        case .ownerTouched: L.text("live.errand.end.youTouched")
        case .phoneCall: L.text("live.errand.end.call")
        case .locked: L.text("live.errand.end.locked")
        case .recordingStopped, .notShared: L.text("live.errand.end.notShared")
        case .boardGone: L.text("live.errand.end.boardGone")
        case .touchNotFelt, .handOffAim: L.text("live.errand.end.offAim")
        case .homeIgnored, .turnNotSeen: L.text("live.errand.end.notThere")
        case .noEffect, .typedWrong: L.text("live.errand.end.noEffect")
        case .noPictures, .noAnswer: L.text("live.errand.end.notClear")
        case .notCovered: L.text("live.errand.end.secret")
        case .outOfTime: L.text("live.errand.end.outOfTime")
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
    public static let keptAfter: TimeInterval = 600

    public static func begin(app: String, _ line: String, until: Date) async -> PhoneErrandCardNews {
        await endAll()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return .turnedOff }
        do {
            let content = ActivityContent(state: PhoneErrandLiveState(.working, line), staleDate: until)
            _ = try Activity.request(attributes: PhoneErrandAttributes(app: app), content: content)
            return .shown
        } catch {
            return .failed(String(describing: error))
        }
    }

    public static func tell(_ line: String) async {
        for activity in Activity<PhoneErrandAttributes>.activities {
            await activity.update(ActivityContent(state: PhoneErrandLiveState(.working, line), staleDate: activity.content.staleDate))
        }
    }

    public static func finish(_ state: PhoneErrandLiveState) async -> Bool {
        let shown = Activity<PhoneErrandAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
        for activity in shown {
            await activity.update(
                ActivityContent(state: state, staleDate: nil),
                alertConfiguration: AlertConfiguration(title: "\(state.phase.title)", body: "\(state.line)", sound: .default)
            )
        }
        return !shown.isEmpty
    }

    public static func leaveOnLockScreen(until: Date) async {
        for activity in Activity<PhoneErrandAttributes>.activities {
            await activity.end(activity.content, dismissalPolicy: .after(until))
        }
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
