import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

struct BrowserLiveView: View {
    let model: BrowserLiveModel
    let standing: BrowserLiveStanding
    let saying: String?
    let bottomInset: CGFloat
    let close: () -> Void
    let resume: (() -> Void)?
    let card: AnyView?
    let openOnPhone: (URL) -> Void
    @State private var area: CGSize = .zero
    @State private var anchor: BrowserLiveAnchor?
    @Environment(\.displayScale) private var displayScale
    #if os(macOS)
    @State private var typed = ""
    #endif

    var body: some View {
        VStack(spacing: 0) {
            header
            page
            if !model.typing { footer }
            #if os(macOS)
            typing
            #endif
        }
        .padding(.bottom, bottomInset)
        .background(Color.hmBackground.ignoresSafeArea())
        .task(id: area == .zero) {
            guard area != .zero else { return }
            await model.run(size: size)
        }
        .onChange(of: area) { old, new in
            guard old != .zero, new != .zero else { return }
            Task { await model.resize(size) }
        }
        .modifier(BrowserLiveDialog(ask: model.ask) { ask, value in Task { await model.answer(ask, with: value) } })
    }

    private var size: BrowserLiveSize {
        BrowserLiveSize(width: area.width, height: area.height, scale: displayScale, quality: Int(DesignTokens.Chat.liveQuality))
    }

    private func measured(_ size: CGSize) {
        guard size.width > 0, size.height > 0, size.width != area.width || size.height > area.height else { return }
        area = size
        BrowserLivePlace.remember(size, scale: displayScale)
    }

    private var header: some View {
        BrowserHeader(close: close) {
            BrowserSightClock(model: model) { words in
                BrowserStatusPill(status: Self.status(model, words: words, standing: standing))
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(model.mode == .takeover ? "browser.live.driving" : "browser.live.watching")
        } trailing: {
            more
        }
    }

    static func status(_ model: BrowserLiveModel, words: BrowserSightWords?, standing: BrowserLiveStanding) -> BrowserLiveStatus {
        if let sending = model.sending { return BrowserLiveStatus(state: L.format("browser.live.ask.sending", sending.share.formatted(.percent.precision(.fractionLength(0))))) }
        switch model.notice {
        case .notFilled: return BrowserLiveStatus(state: L.text("browser.live.ask.notFilled"))
        case let .fileTooBig(bytes): return BrowserLiveStatus(state: L.format("browser.live.ask.tooBig", ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .memory)))
        case let .controlEnding(seconds): return BrowserLiveStatus(state: L.format("browser.live.ending", String(seconds)))
        case .timeLimit: return BrowserLiveStatus(state: L.text("browser.live.timeLimit"))
        case .takenElsewhere: return BrowserLiveStatus(state: L.text("browser.live.takenElsewhere"))
        case .busy: return BrowserLiveStatus(state: L.text("browser.sight.busy"))
        case .refused, nil: break
        }
        switch model.phase {
        case .ended: return BrowserLiveStatus(state: L.text("browser.live.title"))
        case .connecting where model.frame == nil: return BrowserLiveStatus(state: L.text("browser.live.connecting"))
        case .connecting, .live: break
        }
        return BrowserLiveStatus(sight: model.sight?.phase, words: words, driving: model.mode == .takeover, standing: standing, host: model.host)
    }

    private var more: some View {
        GlassCircleMenu(Text(L.text("browser.live.more")), size: DesignTokens.Size.minTapTarget) {
            if let address = model.ownAddress {
                Button(OwnDevice.text("browser.phone.open")) { openOnPhone(address) }
                    .accessibilityIdentifier("browser.phone.menu")
            }
            if let desk = offeredShape {
                Button(L.text(desk ? "browser.live.computerVersion" : "browser.live.phoneVersion")) {
                    guard let screen = BrowserLivePlace.current else { return }
                    Task { await model.reshape(screen, desk: desk) }
                }
                .accessibilityIdentifier("browser.live.shape")
            }
            Button(L.text("browser.live.openAgain")) { Task { await model.openAgain() } }
                .accessibilityIdentifier("browser.live.openAgain")
        } icon: {
            Icon(.working, size: DesignTokens.IconSize.listRow)
        }
        .disabled(model.phase != .live || model.sight?.phase == .idle)
        .accessibilityIdentifier("browser.live.more")
    }

    private var offeredShape: Bool? {
        guard let sight = model.sight, sight.hasPicture, let shape = sight.shape else { return nil }
        #if os(iOS)
        return shape == .phone
        #else
        return shape == .phone ? true : nil
        #endif
    }

    private var page: some View {
        GeometryReader { proxy in
            ZStack(alignment: .bottom) {
                if let frame = model.frame {
                    BrowserLiveCanvas(
                        frame: frame,
                        driving: model.mode == .takeover,
                        zoom: model.zoom,
                        typing: model.typing,
                        ask: model.ask,
                        place: { anchor = $0 },
                        label: L.format("browser.live.pageLabel", model.host ?? ""),
                        act: act
                    )
                } else {
                    BrowserSightView(model: model, openOnPhone: openOnPhone)
                }
                if let ask = model.ask, !ask.isDialog, let anchor, anchor.ask == ask.id {
                    BrowserLiveAnswering(ask: ask, model: model)
                        .frame(width: anchor.rect.width, height: anchor.rect.height)
                        .position(x: anchor.rect.midX, y: anchor.rect.midY)
                        .id(ask.id)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .onAppear { measured(proxy.size) }
            .onChange(of: proxy.size) { _, new in measured(new) }
        }
    }

    enum Footer: Equatable {
        case stoodAside
        case stopped
        case site(BrowserSight.Phase, String)
        case card
        case saying(String)
    }

    static func footer(_ model: BrowserLiveModel, standing: BrowserLiveStanding, saying: String?, hasCard: Bool, resumes: Bool) -> Footer? {
        if model.himawariStands(aside: standing) { return .stoodAside }
        if model.mode == .takeover { return nil }
        if hasCard, standing == .waitingForOwner { return .card }
        if let phase = model.sight?.phase, phase == .refused || phase == .needsYou, model.sight?.hasPicture == true, let words = model.words(at: .now) { return .site(phase, words.title) }
        if standing == .stopped, resumes { return .stopped }
        return saying.map { .saying($0) }
    }

    @ViewBuilder
    private var footer: some View {
        if let shown = Self.footer(model, standing: standing, saying: saying, hasCard: card != nil, resumes: resume != nil) {
            VStack(alignment: .leading, spacing: 10) {
                switch shown {
                case .stoodAside:
                    line(L.text("browser.live.stoodAside"))
                    goOn("browser.live.giveBack") { Task { await model.giveBack() } }
                case .stopped:
                    line(L.text("browser.live.stoppedHere"))
                    goOn("browser.live.resume") { resume?() }
                case let .site(phase, words):
                    line(words)
                        .accessibilityIdentifier("browser.sight.\(phase.rawValue)")
                    if phase == .refused, let address = model.ownAddress { otherWay(address) }
                case .card:
                    card
                case let .saying(words):
                    line(words)
                        .lineLimit(2)
                        .accessibilityIdentifier("browser.live.saying")
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .overlay(alignment: .top) { RowSeparator() }
        }
    }

    private func line(_ words: String) -> some View {
        Text(words)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmText)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func otherWay(_ address: URL) -> some View {
        HStack(spacing: 10) {
            Button(action: close) {
                Text(L.text("browser.phone.noNeed"))
                    .frame(maxWidth: .infinity)
            }
            .prominentButton(.secondary)
            .accessibilityIdentifier("browser.phone.noNeed")
            Button { openOnPhone(address) } label: {
                Text(OwnDevice.text("browser.phone.open"))
                    .frame(maxWidth: .infinity)
            }
            .prominentButton()
            .accessibilityIdentifier("browser.phone.open")
        }
        .controlSize(.large)
    }

    private func goOn(_ identifier: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(L.text("browser.live.goOn"))
                .frame(maxWidth: .infinity)
        }
        .prominentButton()
        .controlSize(.large)
        .accessibilityIdentifier(identifier)
    }

    private func act(_ action: BrowserLiveCanvas.Action) {
        model.inOrder { model in
            switch action {
            case let .tap(x, y): await model.tap(x: x, y: y)
            case let .press(phase, x, y): await model.press(phase, x: x, y: y)
            case let .scroll(x, y, dx, dy): await model.scroll(x: x, y: y, dx: dx, dy: dy)
            case let .text(text): await model.type(text)
            case let .key(key): await model.press(key)
            }
        }
    }

    #if os(macOS)
    @ViewBuilder
    private var typing: some View {
        if model.mode == .takeover {
            HStack(spacing: 8) {
                TextField(L.text("browser.live.typeHint"), text: $typed)
                    .hmType(DesignTokens.TypeScale.body)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit(sendTyped)
                    .accessibilityIdentifier("browser.live.text")
                Button(L.text("browser.live.send"), action: sendTyped)
                    .buttonStyle(.bordered)
                    .disabled(typed.isEmpty)
                    .accessibilityIdentifier("browser.live.send")
                Menu {
                    ForEach(BrowserLiveKey.allCases, id: \.self) { key in
                        Button(L.text("browser.live.key.\(key.rawValue)")) { Task { await model.press(key) } }
                    }
                } label: {
                    Text(L.text("browser.live.keys"))
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("browser.live.keys")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
    }

    private func sendTyped() {
        let text = typed
        typed = ""
        Task { await model.type(text) }
    }
    #endif

    static func decode(_ data: Data) -> Image? {
        #if canImport(UIKit)
        UIImage(data: data).map(Image.init(uiImage:))
        #elseif canImport(AppKit)
        NSImage(data: data).map(Image.init(nsImage:))
        #else
        nil
        #endif
    }
}
