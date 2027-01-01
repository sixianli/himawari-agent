#if os(iOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct CallSightWindow: View {
    enum Size {
        case card
        case full
        case mini
    }

    let sight: CallSight
    let size: Size
    let bar: CGFloat
    let pills: CGFloat
    let underFlower: Bool
    let picture: AnyView
    let resize: (() -> Void)?
    let covers: (CGFloat) -> Void
    private let sides = ChatPuckSides()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { proxy in
            window(of: cardHeight(in: proxy.size.height))
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                .onChange(of: covered(in: proxy.size.height), initial: true) { _, covered in covers(covered) }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.sightSeconds), value: size)
    }

    private var top: CGFloat {
        let flower = underFlower && (size == .card || pills > 0) ? sides.side(atLatest: size == .mini) + DesignTokens.Chat.puckBannerGap : 0
        return DesignTokens.Chat.puckTop + flower + pills
    }

    private func cardHeight(in height: CGFloat) -> CGFloat {
        min(DesignTokens.Chat.sightHeight, (height - top) * DesignTokens.Chat.sightShare)
    }

    private func covered(in height: CGFloat) -> CGFloat {
        switch size {
        case .card: top + cardHeight(in: height)
        case .mini: top + DesignTokens.Chat.sightMiniHeight
        case .full: 0
        }
    }

    private func window(of cardHeight: CGFloat) -> some View {
        Color.clear
            .frame(maxWidth: size == .mini ? DesignTokens.Chat.sightMiniWidth : .infinity)
            .frame(maxHeight: size == .full ? .infinity : size == .mini ? DesignTokens.Chat.sightMiniHeight : cardHeight)
            .background {
                picture
                    .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                    .ignoresSafeArea(.container, edges: size == .full ? .all : [])
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(L.text("voice.sight.picture")))
                    .accessibilityAddTraits(.isImage)
                    .accessibilityIdentifier("voice.sight.picture")
            }
            .overlay(alignment: size == .full ? .topTrailing : .bottomTrailing) { controls }
            .overlay(alignment: .bottomLeading) { reminder }
            .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.sightSeconds), value: sight.remindsPasswords)
            .padding(.top, size == .full ? 0 : top)
            .padding(.horizontal, size == .full ? 0 : DesignTokens.Chat.sightEdge)
    }

    @ViewBuilder
    private var reminder: some View {
        if sight.remindsPasswords, size != .mini {
            Text(L.text("voice.sight.passwords"))
                .font(.subheadline)
                .foregroundStyle(Color.primary)
                .padding(DesignTokens.Chat.sightButtonInset)
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.sightMiniRadius, style: .continuous))
                .environment(\.colorScheme, .dark)
                .padding(DesignTokens.Chat.sightButtonInset)
                .padding(.trailing, size == .card ? reminderRoom : 0)
                .padding(.bottom, size == .full ? bar : 0)
                .transition(.opacity)
                .onAppear { AccessibilityNotification.Announcement(L.text("voice.sight.passwords")).post() }
                .accessibilityIdentifier("voice.sight.passwords")
        }
    }

    private var reminderRoom: CGFloat {
        let buttons: CGFloat = sight.hasLight ? 2 : 1
        return buttons * DesignTokens.Chat.sightButton + (buttons - 1) * DesignTokens.Chat.sightButtonGap + DesignTokens.Chat.sightButtonInset
    }

    private var radius: CGFloat {
        switch size {
        case .card: DesignTokens.Chat.sightRadius
        case .full: 0
        case .mini: DesignTokens.Chat.sightMiniRadius
        }
    }

    @ViewBuilder
    private var controls: some View {
        if let resize { controls(resize) }
    }

    @ViewBuilder
    private func controls(_ resize: @escaping () -> Void) -> some View {
        if size == .mini {
            Button(action: resize) { Color.clear.contentShape(Rectangle()) }
                .keepsKeyboardOnTap()
                .accessibilityLabel(Text(L.text("voice.sight.enlarge")))
                .accessibilityIdentifier("voice.sight.size")
        } else {
            let layout = size == .full
                ? AnyLayout(VStackLayout(spacing: DesignTokens.Chat.sightButtonGap))
                : AnyLayout(HStackLayout(spacing: DesignTokens.Chat.sightButtonGap))
            layout {
                if sight.hasLight {
                    button(
                        .bolt,
                        label: sight.lit ? "voice.sight.light.off" : "voice.sight.light.on",
                        id: "voice.sight.light",
                        look: sight.lit ? .solid : .line
                    ) { sight.toggleLight() }
                }
                button(
                    size == .full ? .arrowsMinimize : .arrowsMaximize,
                    label: size == .full ? "voice.sight.shrink" : "voice.sight.enlarge",
                    id: "voice.sight.size",
                    look: .line,
                    action: resize
                )
            }
            .padding(DesignTokens.Chat.sightButtonInset)
            .padding(.top, size == .full ? top : 0)
        }
    }

    private func button(_ icon: IconName, label: String, id: String, look: DotButtonStyle.Look, action: @escaping () -> Void) -> some View {
        Button(action: action) { Icon(icon, size: DesignTokens.Chat.sightButtonIcon) }
            .buttonStyle(DotButtonStyle(look: look, dot: DesignTokens.Chat.sightButton, target: DesignTokens.Chat.sightButton))
            .glassEffect(.regular, in: Circle())
            .environment(\.colorScheme, .dark)
            .accessibilityLabel(Text(L.text(label)))
            .accessibilityIdentifier(id)
    }
}
#endif
