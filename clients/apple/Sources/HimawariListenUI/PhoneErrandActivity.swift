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
            if state.phase.canStop {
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
        case .watching: L.text("live.errand.watching")
        case .resting: L.text("live.errand.resting")
        case .yours: L.text("live.errand.yours")
        case .done: L.text("live.errand.done")
        case .stopped: L.text("live.errand.stopped")
        }
    }

    var short: String {
        switch self {
        case .working, .watching: L.text("live.errand.short.working")
        case .resting: L.text("live.errand.short.resting")
        case .yours: L.text("live.errand.short.yours")
        case .done: L.text("live.errand.short.done")
        case .stopped: L.text("live.errand.short.stopped")
        }
    }
}

extension PhoneErrandLiveState {
    var tiny: String? {
        switch phase {
        case .working, .watching: step.map { L.format("live.errand.tiny.step", $0) } ?? L.text("live.errand.tiny.starting")
        case .yours: L.text("live.errand.tiny.yours")
        case .done: L.text("live.errand.tiny.done")
        case .stopped: L.text("live.errand.tiny.stopped")
        case .resting: nil
        }
    }
}

public struct PhoneErrandTinyIsland: View {
    private let state: PhoneErrandLiveState

    public init(state: PhoneErrandLiveState) {
        self.state = state
    }

    public var body: some View {
        Group {
            if let words = state.tiny {
                Text(verbatim: words)
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Color.hmText)
                    .lineLimit(1)
                    .minimumScaleFactor(DesignTokens.Chat.liveActivityIslandTinyScale)
            } else {
                LookMark()
            }
        }
        .frame(width: side, height: side)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: [state.tiny, state.phase.title, state.line].compactMap { $0 }.joined(separator: " · ")))
    }

    private var side: CGFloat {
        state.tiny == nil ? DesignTokens.Chat.liveActivityIslandMark : DesignTokens.Chat.liveActivityIslandTiny
    }
}

public enum PhoneErrandWords {
    public static var waking: String { L.text("live.errand.step.waking") }
    public static var resting: String { L.text("live.errand.resting.line") }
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
    public static let keptAfter = PhoneErrandLiveState.keptAfter

    private static var running: [Activity<PhoneErrandAttributes>] {
        Activity<PhoneErrandAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
    }

    public static func begin(app: String, _ line: String, until: Date, inFront: Bool) async -> PhoneErrandCardNews {
        let content = ActivityContent(state: PhoneErrandLiveState(.working, line), staleDate: until)
        if !inFront, let kept = running.first {
            await kept.update(content, alertConfiguration: alert(content.state))
            return .shown
        }
        await endAll()
        return open(app: app, content)
    }

    private static func open(app: String, _ content: ActivityContent<PhoneErrandLiveState>) -> PhoneErrandCardNews {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return .turnedOff }
        do {
            _ = try Activity.request(attributes: PhoneErrandAttributes(app: app), content: content)
            return .shown
        } catch {
            return .failed(String(describing: error))
        }
    }

    private static func alert(_ state: PhoneErrandLiveState) -> AlertConfiguration {
        AlertConfiguration(title: "\(state.phase.title)", body: "\(state.line)", sound: .default)
    }

    public static func rest() async {
        let content = ActivityContent(state: PhoneErrandLiveState(.resting, PhoneErrandWords.resting), staleDate: nil)
        guard let kept = running.first else {
            _ = open(app: "", content)
            return
        }
        await kept.update(content)
    }

    public static func endResting() async {
        for activity in running where activity.content.state.phase == .resting { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    public static func tell(_ line: String, watching: Bool = false) async {
        for activity in running {
            await activity.update(ActivityContent(state: activity.content.state.moved(to: line, watching: watching), staleDate: activity.content.staleDate))
        }
    }

    public static func finish(_ state: PhoneErrandLiveState) async -> Bool {
        let shown = running
        for activity in shown { await activity.update(ActivityContent(state: state, staleDate: nil), alertConfiguration: alert(state)) }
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
