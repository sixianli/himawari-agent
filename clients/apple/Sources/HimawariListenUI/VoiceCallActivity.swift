import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
#endif

public enum VoiceCallCommand: Sendable, Equatable {
    case mute
    case unmute
    case end
}

@MainActor
public final class VoiceCallCommandCenter {
    public static let shared = VoiceCallCommandCenter(endActivities: VoiceCallCommandCenter.endSystemActivities)

    public var handler: (@MainActor (VoiceCallCommand) async -> Void)?
    private let endActivities: @MainActor () async -> Void

    public init(endActivities: @escaping @MainActor () async -> Void) {
        self.endActivities = endActivities
    }

    public func perform(_ command: VoiceCallCommand) async {
        guard let handler else { return await endActivities() }
        await handler(command)
    }

    public static func endSystemActivities() async {
        #if canImport(ActivityKit) && os(iOS)
        await VoiceCallActivities.endAll()
        #endif
    }
}

extension VoiceStatus {
    public var shortText: String { L.text("live.call.\(rawValue)") }
}

public struct VoiceCallCard<Mute: View, End: View>: View {
    private let state: VoiceCallLiveState
    private let now: Date?
    private let mute: Mute
    private let end: End

    public init(state: VoiceCallLiveState, now: Date? = nil, @ViewBuilder mute: (Icon) -> Mute, @ViewBuilder end: (Icon) -> End) {
        self.state = state
        self.now = now
        self.mute = mute(Icon(state.muted ? .microphoneOff : .microphone, size: DesignTokens.IconSize.listRow))
        self.end = end(Icon(.x, size: DesignTokens.IconSize.listRow))
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            VoiceCallHeading(state: state, now: now)
            mute
                .buttonStyle(Self.round(state.muted ? .solid : .soft))
                .accessibilityLabel(Text(L.text(state.muted ? "live.call.unmute" : "live.call.mute")))
                .accessibilityIdentifier("voice.card.mute")
            end
                .buttonStyle(Self.round(.solid))
                .accessibilityLabel(Text(L.text("live.call.end")))
                .accessibilityIdentifier("voice.card.end")
        }
        .padding(DesignTokens.Size.cardPaddingX)
    }

    private static func round(_ look: DotButtonStyle.Look) -> DotButtonStyle {
        DotButtonStyle(look: look, dot: DesignTokens.Chat.liveActivityButton, target: DesignTokens.Chat.liveActivityButton)
    }
}

struct VoiceCallHeading: View {
    let state: VoiceCallLiveState?
    var now: Date?

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            SunflowerMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(verbatim: "Himawari")
                    .font(.headline)
                    .foregroundStyle(Color.hmText)
                detail
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder
    private var detail: some View {
        if let state {
            HStack(spacing: 0) {
                Text(verbatim: "\(state.status.shortText) · ")
                ListenElapsedText(startedAt: state.startedAt, now: now)
            }
        } else {
            Text(L.text("live.call.ended"))
        }
    }
}

#if canImport(ActivityKit) && os(iOS)
public struct VoiceCallAttributes: ActivityAttributes {
    public typealias ContentState = VoiceCallLiveState

    public init() {}
}

public enum VoiceCallActivities {
    public static func endAll() async {
        for activity in Activity<VoiceCallAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
}

public struct MuteVoiceCallIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Mute the call"
    public static let isDiscoverable = false

    public init() {}

    public func perform() async throws -> some IntentResult {
        await VoiceCallCommandCenter.shared.perform(.mute)
        return .result()
    }
}

public struct UnmuteVoiceCallIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Unmute the call"
    public static let isDiscoverable = false

    public init() {}

    public func perform() async throws -> some IntentResult {
        await VoiceCallCommandCenter.shared.perform(.unmute)
        return .result()
    }
}

public struct EndVoiceCallIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "End the call"
    public static let isDiscoverable = false

    public init() {}

    public func perform() async throws -> some IntentResult {
        await VoiceCallCommandCenter.shared.perform(.end)
        return .result()
    }
}
#endif
