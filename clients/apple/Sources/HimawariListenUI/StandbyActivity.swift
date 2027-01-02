import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
import WidgetKit
#endif

@MainActor
public final class StandbyCommandCenter {
    public static let shared = StandbyCommandCenter()

    public struct Commands {
        let talk: @MainActor () async -> Bool
        let resume: @MainActor () -> Void

        public init(talk: @escaping @MainActor () async -> Bool, resume: @escaping @MainActor () -> Void) {
            self.talk = talk
            self.resume = resume
        }
    }

    public var commands: Commands?
    private let waits: [Duration]

    public init(waits: [Duration] = Array(repeating: .milliseconds(200), count: 15)) {
        self.waits = waits
    }

    public func talk() async -> Bool {
        guard let commands = await ready() else { return false }
        return await commands.talk()
    }

    public func resume() async {
        await ready()?.resume()
    }

    private func ready() async -> Commands? {
        for wait in waits where commands == nil { try? await Task.sleep(for: wait) }
        return commands
    }
}

extension StandbyLiveState {
    public var title: String {
        switch phase {
        case .waiting: L.text("live.standby")
        case let .call(status): status.shortText
        case .stopped: L.text("live.standby.stopped")
        }
    }

    public var detail: String {
        switch phase {
        case .waiting: L.text("live.standby.waiting")
        case .call(.speaking): L.text(ears ? "live.standby.inEars" : "live.standby.aloud")
        case .call: L.text("live.standby.awake")
        case let .stopped(trouble): Self.reason(trouble)
        }
    }

    public static func reason(_ trouble: StandbyTrouble) -> String { L.text("live.standby.\(trouble.rawValue)") }
}

public struct StandbyCard<Resume: View>: View {
    private let state: StandbyLiveState?
    private let resume: Resume

    public init(state: StandbyLiveState?, @ViewBuilder resume: () -> Resume) {
        self.state = state
        self.resume = resume()
    }

    private var isStopped: Bool {
        guard let state else { return true }
        if case .stopped = state.phase { return true }
        return false
    }

    public var body: some View {
        HimawariActivityCard(
            title: state?.title ?? L.text("live.standby.stopped"),
            subtitle: state?.detail ?? L.text("live.standby.again")
        ) {
            if isStopped {
                resume
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("standby.card.resume")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("standby.card")
    }
}

public enum StandbyText {
    public static var stopped: String { L.text("live.standby.stopped") }
    public static var again: String { L.text("live.standby.again") }
    public static var resume: String { L.text("live.standby.resume") }
}

#if canImport(ActivityKit) && os(iOS)
public struct StandbyAttributes: ActivityAttributes {
    public typealias ContentState = StandbyLiveState

    public init() {}
}

public struct TalkToHimawariIntent: AudioRecordingIntent {
    public static let title: LocalizedStringResource = "和 Himawari 说话"
    public static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

    public init() {}

    public func perform() async throws -> some IntentResult {
        if await StandbyCommandCenter.shared.talk() { return .result() }
        try await continueInForeground(alwaysConfirm: false)
        _ = await StandbyCommandCenter.shared.talk()
        return .result()
    }
}

public struct ResumeStandbyIntent: LiveActivityIntent, AudioRecordingIntent {
    public static let title: LocalizedStringResource = "重新待命"
    public static let isDiscoverable = false

    public init() {}

    public func perform() async throws -> some IntentResult {
        await StandbyCommandCenter.shared.resume()
        return .result()
    }
}

public struct StandbyActivityWidget: Widget {
    public init() {}

    public var body: some WidgetConfiguration {
        ActivityConfiguration(for: StandbyAttributes.self) { context in
            StandbyActivityCard(state: context.isStale ? nil : context.state)
                .activityBackgroundTint(Color.hmSurface)
                .activitySystemActionForegroundColor(Color.hmText)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    StandbyActivityCard(state: context.isStale ? nil : context.state)
                        .environment(\.colorScheme, .dark)
                }
            } compactLeading: {
                HimawariIslandLabel(context.isStale ? StandbyText.stopped : context.state.title)
            } compactTrailing: {
                EmptyView()
            } minimal: {
                LookMark()
                    .frame(width: DesignTokens.Chat.liveActivityIslandMark, height: DesignTokens.Chat.liveActivityIslandMark)
            }
        }
    }
}

struct StandbyActivityCard: View {
    let state: StandbyLiveState?

    var body: some View {
        StandbyCard(state: state) {
            Button(intent: ResumeStandbyIntent()) { Text(StandbyText.resume) }
        }
    }
}

public struct TalkToHimawariControl: ControlWidget {
    public init() {}

    public var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "win.siyi.himawari.talk") {
            ControlWidgetButton(action: TalkToHimawariIntent()) {
                Label(L.text("live.standby.talk"), systemImage: "waveform")
            }
        }
        .displayName(LocalizedStringResource(stringLiteral: L.text("live.standby.talk")))
    }
}
#endif
