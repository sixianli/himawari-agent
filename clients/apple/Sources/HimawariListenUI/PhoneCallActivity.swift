import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import AppIntents
#endif

@MainActor
public final class PhoneCallCommandCenter {
    public static let shared = PhoneCallCommandCenter()

    public var hangUp: (@MainActor (_ callId: String) async -> Void)?

    public init() {}

    public func perform(hangUp callId: String) async {
        await hangUp?(callId)
    }
}

extension PhoneCallLiveState.Phase {
    public var shortText: String { L.text("live.phone.\(rawValue)") }
}

public struct PhoneCallCard<HangUp: View>: View {
    private let shop: String
    private let state: PhoneCallLiveState
    private let now: Date?
    private let hangUp: HangUp

    public init(shop: String, state: PhoneCallLiveState, now: Date? = nil, @ViewBuilder hangUp: (Icon) -> HangUp) {
        self.shop = shop
        self.state = state
        self.now = now
        self.hangUp = hangUp(Icon(.phoneOff, size: DesignTokens.IconSize.listRow))
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            SunflowerMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(verbatim: shop)
                    .font(.headline)
                    .foregroundStyle(Color.hmText)
                    .lineLimit(1)
                detail
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if state.phase != .over {
                hangUp
                    .buttonStyle(DotButtonStyle(look: .solid, dot: DesignTokens.Chat.liveActivityButton, target: DesignTokens.Chat.liveActivityButton))
                    .accessibilityLabel(Text(L.text("live.phone.hangUp")))
                    .accessibilityIdentifier("phone.card.hangUp")
            }
        }
        .padding(DesignTokens.Size.cardPaddingX)
    }

    @ViewBuilder
    private var detail: some View {
        if let startedAt = state.startedAt {
            HStack(spacing: 0) {
                Text(verbatim: "\(state.phase.shortText) · ")
                ListenElapsedText(startedAt: startedAt, now: now)
            }
        } else {
            Text(verbatim: state.phase.shortText)
        }
    }
}

#if canImport(ActivityKit) && os(iOS)
public struct PhoneCallAttributes: ActivityAttributes {
    public typealias ContentState = PhoneCallLiveState

    public var callId: String
    public var shop: String

    public init(callId: String, shop: String) {
        self.callId = callId
        self.shop = shop
    }

    public var opening: PhoneCallOpening { PhoneCallOpening(callId: callId, shop: shop) }
}

public struct HangUpPhoneCallIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Hang up the phone call"
    public static let isDiscoverable = false

    @Parameter(title: "Call")
    public var callId: String

    public init() {}

    public init(callId: String) {
        self.callId = callId
    }

    public func perform() async throws -> some IntentResult {
        await PhoneCallCommandCenter.shared.perform(hangUp: callId)
        return .result()
    }
}
#endif
