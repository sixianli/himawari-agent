import HimawariCore
import HimawariDesign
import SwiftUI

public struct ListenIslandCompact: View {
    private let state: ListenLiveState
    private let now: Date?

    public init(state: ListenLiveState, now: Date? = nil) {
        self.state = state
        self.now = now
    }

    public var body: some View {
        HStack {
            HStack(spacing: 6) {
                SunflowerMark()
                    .frame(width: 18, height: 18)
                Text(L.text(state.phase == .paused ? "live.paused" : "live.listening"))
                    .font(.system(size: 13, weight: .semibold))
            }
            Spacer(minLength: 8)
            ListenElapsedText(startedAt: state.startedAt, now: now)
                .font(.rounded(13, weight: .regular))
                .foregroundStyle(.white.opacity(0.8))
                .monospacedDigit()
        }
        .foregroundStyle(.white)
    }
}

public struct LockScreenBackdrop<Content: View>: View {
    private let time: String
    private let date: String
    private let content: Content

    public init(clock: Date, @ViewBuilder content: () -> Content) {
        time = clock.formatted(.dateTime.hour(.defaultDigits(amPM: .omitted)).minute())
        date = clock.formatted(.dateTime.month().day().weekday(.abbreviated))
        self.content = content()
    }

    public var body: some View {
        ZStack {
            LinearGradient(
                stops: [
                    .init(color: Color(.sRGB, red: 59 / 255, green: 50 / 255, blue: 20 / 255, opacity: 1), location: 0),
                    .init(color: Color(.sRGB, red: 35 / 255, green: 42 / 255, blue: 28 / 255, opacity: 1), location: 0.6),
                    .init(color: Color(.sRGB, red: 28 / 255, green: 29 / 255, blue: 26 / 255, opacity: 1), location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            RadialGradient(
                colors: [Color(.sRGB, red: 122 / 255, green: 84 / 255, blue: 16 / 255, opacity: 1), .clear],
                center: UnitPoint(x: 300 / 390, y: 120 / 844),
                startRadius: 0,
                endRadius: 400
            )
            VStack(spacing: 0) {
                Text(date)
                    .font(.system(size: 20))
                    .foregroundStyle(.white.opacity(0.88))
                Text(time)
                    .font(.rounded(96, weight: .bold))
                    .tracking(-2)
                    .foregroundStyle(.white)
                Spacer(minLength: 0)
                content
                    .padding(.horizontal, 12)
                    .padding(.bottom, 34)
            }
            .padding(.top, 78)
        }
        .ignoresSafeArea()
        .environment(\.colorScheme, .dark)
    }
}

public struct LockNotificationCard: View {
    private let title: String
    private let bodyText: String
    private let when: String
    private let actions: [String]

    public init(title: String, body: String, when: String, actions: [String]) {
        self.title = title
        bodyText = body
        self.when = when
        self.actions = actions
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 10) {
                    SunflowerMark()
                        .frame(width: 24, height: 24)
                        .background(Color(.sRGB, red: 252 / 255, green: 252 / 255, blue: 251 / 255, opacity: 1), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    Text(title)
                        .font(.system(size: 15, weight: .semibold))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(when)
                        .font(.system(size: 13))
                        .foregroundStyle(Color(.sRGB, red: 214 / 255, green: 215 / 255, blue: 208 / 255, opacity: 1))
                }
                if !bodyText.isEmpty {
                    Text(bodyText)
                        .font(.system(size: 15))
                        .lineSpacing(15 * 0.45 - 4)
                        .foregroundStyle(Color(.sRGB, red: 236 / 255, green: 236 / 255, blue: 232 / 255, opacity: 1))
                        .padding(.leading, 34)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if !actions.isEmpty {
                HStack(spacing: 8) {
                    ForEach(Array(actions.enumerated()), id: \.offset) { index, action in
                        Text(action)
                            .font(.system(size: 15, weight: index == actions.count - 1 ? .semibold : .regular))
                            .foregroundStyle(index == actions.count - 1 ? Color(.sRGB, red: 27 / 255, green: 28 / 255, blue: 25 / 255, opacity: 1) : .white)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(index == actions.count - 1 ? Color.white : Color.white.opacity(0.16), in: Capsule())
                    }
                }
            }
        }
        .foregroundStyle(.white)
        .padding(EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16))
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(.white.opacity(0.12), lineWidth: 1))
    }
}

extension View {
    public func listenIslandPreviewSurface() -> some View {
        self
            .frame(width: 198, height: 37)
            .background(Color.black, in: Capsule())
    }

    public func listenBannerPreviewSurface() -> some View {
        self
            .hmRaised(RoundedRectangle(cornerRadius: 30, style: .continuous), fill: Color.hmGlass, shadow: DesignTokens.Shadows.liftBig)
            .overlay(RoundedRectangle(cornerRadius: 30, style: .continuous).strokeBorder(Color.hmGlassLine, lineWidth: 1))
            .frame(width: 366)
    }
}

public struct ListenSheetChrome<Content: View>: View {
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        ZStack(alignment: .top) {
            Color.hmScrim.ignoresSafeArea()
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipShape(UnevenRoundedRectangle(topLeadingRadius: DesignTokens.Radius.sheetTop, topTrailingRadius: DesignTokens.Radius.sheetTop, style: .continuous))
                .padding(.top, 58)
                .ignoresSafeArea(edges: .bottom)
        }
        .ignoresSafeArea(edges: .top)
    }
}
