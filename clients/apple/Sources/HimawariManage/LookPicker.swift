#if os(iOS) || os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

private struct LookFace: View {
    let look: ShownLook?

    var body: some View {
        Group {
            if let look, look.files.isEmpty {
                AvatarView(mood: .idle, side: LookLayout.pickSide, look: look, still: true)
            } else if let look {
                LookMark(look, pixels: LookLayout.pickPixels)
            }
        }
        .frame(width: LookLayout.pickSide, height: LookLayout.pickSide)
        .background(Color.hmFill, in: Circle())
        .clipShape(Circle())
    }
}

struct LookRow: View {
    let looks: Looks
    let picked: String
    let pick: (HimawariLook) -> Void
    @ScaledMetric(relativeTo: .footnote) private var width = LookLayout.pickSide

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: LookLayout.pickGap) {
                ForEach(looks.listed?.looks ?? []) { look in
                    choice(look, isPicked: look.id == picked)
                }
            }
            .padding(.horizontal)
            .padding(.vertical, LookLayout.pickRing * 2)
        }
        .scrollIndicators(.hidden)
        .defaultScrollAnchor(.center, for: .alignment)
    }

    private func choice(_ look: HimawariLook, isPicked: Bool) -> some View {
        Button { pick(look) } label: {
            VStack(spacing: LookLayout.pickNameGap) {
                LookFace(look: looks.picture(of: look))
                    .overlay {
                        Circle()
                            .strokeBorder(isPicked ? Color.hmText : Color.hmSeparator, lineWidth: isPicked ? LookLayout.pickRing : LookLayout.pickLine)
                            .padding(isPicked ? -LookLayout.pickRing : 0)
                    }
                Text(look.name(in: ManageLanguage.current.rawValue))
                    .font(.footnote.weight(isPicked ? .semibold : .regular))
                    .foregroundStyle(isPicked ? Color.hmText : Color.hmMuted)
                    .multilineTextAlignment(.center)
            }
            .frame(width: max(width, LookLayout.pickSide))
        }
        .buttonStyle(.pressable)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(look.name(in: ManageLanguage.current.rawValue)))
        .accessibilityAddTraits(isPicked ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("look.\(look.id)")
    }
}

private struct LookNotChanged: View {
    let looks: Looks

    var body: some View {
        if looks.couldNotChange {
            Text(M.lookNotChanged)
                .font(.footnote)
                .foregroundStyle(Color.hmDanger)
                .multilineTextAlignment(.center)
                .padding(.horizontal)
        }
    }
}

private struct LookFromPhoto: View {
    let looks: Looks
    let primary: Bool
    let kept: () -> Void
    @State private var open = false
    @Environment(\.lookStaging) private var staged

    var body: some View {
        if looks.making != nil {
            Button { open = true } label: {
                Text(M.lookFromPhoto).frame(maxWidth: .infinity)
            }
            .prominentButton(primary ? .glass : .secondary)
            .controlSize(.large)
            .accessibilityIdentifier("look.from-photo")
            .hmCover(isPresented: $open) {
                LookCameraPage(looks: looks, staged: staged) { chosen in
                    open = false
                    if chosen { kept() }
                }
            }
        }
    }
}

struct LookSheet: View {
    let looks: Looks
    let close: () -> Void
    @State private var more = false
    @ScaledMetric(relativeTo: .footnote) private var rowHeight = LookLayout.sheetHeight
    @ScaledMetric(relativeTo: .body) private var makeHeight = LookLayout.makeHeight

    private var height: CGFloat { rowHeight + (looks.making == nil ? 0 : makeHeight) }

    private var mine: HimawariLook? { looks.listed?.looks.first { $0.id == looks.current && $0.isMine } }

    var body: some View {
        ReadingPage(color: .hmPage) {
            LookRow(looks: looks, picked: looks.current) { look in
                Task { await looks.choose(look) }
            }
            LookNotChanged(looks: looks)
            LookFromPhoto(looks: looks, primary: true, kept: close)
                .padding(.horizontal)
        }
        .scrollBounceBehavior(.basedOnSize)
        .toolbar {
            if let mine {
                ToolbarItem(placement: .primaryAction) {
                    Button { more = true } label: {
                        Label(M.lookMore, systemImage: "ellipsis")
                    }
                    .accessibilityIdentifier("look.more")
                    .confirmationDialog(M.lookDelete, isPresented: $more, titleVisibility: .hidden) {
                        Button(M.lookDelete, role: .destructive) { Task { await looks.remove(mine) } }
                    } message: {
                        Text(M.lookDeleteDetail)
                    }
                }
            }
        }
        .systemSheet(Text(M.lookTitle), close: close)
        .sheetHeights([.height(height)])
        .presentationDragIndicator(.visible)
        .task { await looks.fetchEveryPicture() }
    }
}

struct FirstLookPage: View {
    let looks: Looks
    @State private var picked = ShownLook.sunflower.id
    @PuckSide(LookLayout.firstSide, upTo: LookLayout.firstSide) private var side: CGFloat

    private var look: HimawariLook? { looks.listed?.looks.first { $0.id == picked } }

    var body: some View {
        ReadingPage(color: .hmBackground) {
            VStack(spacing: LookLayout.firstGap) {
                GlassAvatar(side: side, mood: .idle, look: look.flatMap(looks.picture) ?? .sunflower)
                Text(M.firstLookTitle)
                    .font(.title.bold())
                    .foregroundStyle(Color.hmText)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal)
                LookRow(looks: looks, picked: picked) { picked = $0.id }
            }
            .padding(.top, LookLayout.firstGap * 2)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            VStack {
                LookNotChanged(looks: looks)
                Button { settle() } label: {
                    Text(M.firstLookDone).frame(maxWidth: .infinity)
                }
                .prominentButton()
                .controlSize(.large)
                .disabled(look == nil || looks.choosing != nil)
                .accessibilityIdentifier("look.first.done")
                LookFromPhoto(looks: looks, primary: false) {}
            }
            .padding()
        }
        .interactiveDismissDisabled()
        #if os(macOS)
        .roomOnMac()
        #endif
        .task { await looks.fetchEveryPicture() }
    }

    private func settle() {
        guard let look else { return }
        Task { await looks.chooseFirst(look) }
    }
}

private struct FirstLook: ViewModifier {
    @Environment(\.looks) private var given

    private var looks: Looks { given ?? .shared }

    func body(content: Content) -> some View {
        content.hmCover(isPresented: Binding(get: { looks.asksForAFirst }, set: { _ in })) {
            FirstLookPage(looks: looks)
        }
    }
}

public extension View {
    func asksForAFirstLook() -> some View {
        modifier(FirstLook())
    }
}
#endif
