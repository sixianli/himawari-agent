import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserLiveCard: View {
    let opening: BrowserLiveOpening
    let connect: BrowserLiveConnect
    let standing: () -> BrowserLiveStanding
    let paused: () -> Bool
    let phoneAddress: () -> URL?
    let open: () -> Void
    let gone: () -> Void
    @State private var model: BrowserLiveModel?
    @State private var width: CGFloat = 0
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let standing = standing()
        card(standing)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .task(id: Watching(threadId: opening.threadId, shown: width > 0 && !paused())) {
                guard width > 0, !paused() else { return }
                let watched = BrowserLiveModel.preview(of: opening, keeping: model, connect: connect)
                model = watched
                await watched.run(size: size)
            }
            .onChange(of: model?.onMac == true || !standing.isUnderWay && (model?.lacksPage == true || model?.sight?.phase == .idle)) { _, empty in
                if empty { gone() }
            }
    }

    private struct Watching: Hashable {
        let threadId: String
        let shown: Bool
    }

    private var size: BrowserLiveSize {
        let page = BrowserLivePlace.current.map { CGFloat($0.height) / CGFloat($0.width) } ?? 1
        return BrowserLiveSize(width: width, height: width * page, scale: displayScale, quality: Int(DesignTokens.Chat.liveCardQuality))
    }

    private func card(_ standing: BrowserLiveStanding) -> some View {
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.liveCardRadius, style: .continuous)
        return Button(action: open) {
            VStack(spacing: 0) {
                picture
                    .frame(maxWidth: .infinity)
                    .frame(height: DesignTokens.Chat.liveCardPicture, alignment: .top)
                    .background(Color.hmFill)
                    .clipped()
                caption(standing)
            }
            .background(Color.hmSurface)
            .clipShape(shape)
            .overlay(shape.strokeBorder(Color.hmSeparator, lineWidth: 1))
            .contentShape(shape)
        }
        .buttonStyle(.pressable)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(L.text("browser.live.open")))
        .accessibilityIdentifier("browser.live.preview")
    }

    @ViewBuilder
    private var picture: some View {
        if let frame = model?.frame, let image = BrowserLiveView.decode(frame.image) {
            image
                .resizable()
                .aspectRatio(contentMode: .fill)
        } else if let model {
            BrowserSightView(model: model, offersAnotherTry: false)
        } else {
            Color.clear
        }
    }

    @ViewBuilder
    private func caption(_ standing: BrowserLiveStanding) -> some View {
        if let model {
            BrowserSightClock(model: model) { words in
                let shown = BrowserLiveView.status(model, words: words, standing: standing == .waitingForOwner ? .idle : standing)
                HStack(spacing: 8) {
                    Text(shown.host ?? (phoneAddress() == nil ? shown.whole : model.host ?? shown.whole))
                        .foregroundStyle(Color.hmText)
                        .lineLimit(1)
                        .truncationMode(.head)
                    Spacer(minLength: 0)
                    Text(phoneAddress() != nil ? OwnDevice.text("browser.phone.opened") : (shown.host == nil ? nil : shown.state) ?? (words == nil && model.frame != nil ? L.text("browser.live.openHere") : ""))
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(1)
                }
                .hmType(DesignTokens.TypeScale.secondary)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: DesignTokens.Size.minTapTarget)
        } else {
            Color.clear
                .frame(height: DesignTokens.Size.minTapTarget)
        }
    }
}
