import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

struct BrowserLiveView: View {
    @State private var model: BrowserLiveModel
    @State private var area: CGSize = .zero
    @State private var anchor: BrowserLiveAnchor?
    @AppStorage("browser.live.privacySeen") private var privacySeen = false
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dynamicTypeSize) private var typeSize
    private let standing: BrowserLiveStanding
    private let room: CGSize
    private let stop: (() -> Void)?
    private let close: () -> Void
    #if os(macOS)
    @State private var typed = ""
    #endif

    init(
        opening: BrowserLiveOpening,
        connect: @escaping BrowserLiveConnect,
        handBack: BrowserHandBack?,
        standing: BrowserLiveStanding,
        room: CGSize,
        stop: (() -> Void)?,
        close: @escaping () -> Void
    ) {
        self.standing = standing
        self.room = room
        self.stop = stop
        self.close = close
        _model = State(initialValue: BrowserLiveModel(opening: opening, connect: connect, handBack: handBack))
    }

    var body: some View {
        VStack(spacing: 8) {
            header
            page
                .frame(height: pageHeight)
            #if os(macOS)
            typing
            #endif
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .frame(height: model.mode == .takeover ? max(room.height - DesignTokens.Chat.liveChatRoom, 0) : nil)
        .background(Color.hmBackground)
        .task(id: area == .zero) {
            guard area != .zero else { return }
            await model.run(size: size(DesignTokens.Chat.liveQuality))
        }
        .onChange(of: area) { old, new in
            guard old != .zero, new != .zero else { return }
            Task { await model.resize(size(DesignTokens.Chat.liveQuality)) }
        }
        .onDisappear { model.close() }
        .modifier(BrowserLiveDialog(model: model))
    }

    private func size(_ quality: CGFloat) -> BrowserLiveSize {
        BrowserLiveSize(width: area.width, height: area.height, scale: displayScale, quality: Int(quality))
    }

    private var pageHeight: CGFloat? {
        guard model.mode == .view else { return nil }
        let most = room.height * DesignTokens.Chat.livePageShare
        let ratio = model.frame.map { CGFloat($0.height) / CGFloat(max($0.width, 1)) } ?? DesignTokens.Chat.livePageRatio
        return min(most, room.width * ratio)
    }

    private var header: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        collapse
                        status
                    }
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        controls
                    }
                }
            } else {
                HStack(spacing: 8) {
                    collapse
                    status
                    controls
                }
            }
        }
        .padding(.top, 8)
    }

    private var collapse: some View {
        GlassCircleButton(Text(L.text("browser.live.close")), size: DesignTokens.Size.minTapTarget, action: close) {
            Icon(.chevronDown, size: DesignTokens.IconSize.listRow)
        }
        .accessibilityIdentifier("browser.live.close")
    }

    private var status: some View {
        let driving = model.mode == .takeover
        return HStack(spacing: 8) {
            Circle()
                .fill(Color.hmText)
                .frame(width: DesignTokens.Size.offlineDot, height: DesignTokens.Size.offlineDot)
                .accessibilityHidden(true)
            BrowserSightClock(model: model) { words in
                Text(statusText(words))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(driving ? Color.hmText : Color.hmMuted)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
        .background(Capsule().fill(Color.hmFill))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(driving ? "browser.live.driving" : "browser.live.watching")
    }

    private func statusText(_ words: BrowserSightWords?) -> String {
        if let sending = model.sending { return L.format("browser.live.ask.sending", sending.share.formatted(.percent.precision(.fractionLength(0)))) }
        switch model.notice {
        case .notFilled: return L.text("browser.live.ask.notFilled")
        case let .fileTooBig(bytes): return L.format("browser.live.ask.tooBig", ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .memory))
        case let .controlEnding(seconds): return L.format("browser.live.ending", String(seconds))
        case .timeLimit: return L.text("browser.live.timeLimit")
        case .takenElsewhere: return L.text("browser.live.takenElsewhere")
        case .busy: return L.text("browser.sight.busy")
        case .refused where model.mode == .view: return L.text("browser.live.notYours")
        default: break
        }
        if case let .ended(reason) = model.phase {
            switch reason {
            case BrowserLiveModel.noPageReason: return L.text("browser.live.noPage")
            case BrowserLiveModel.onMacReason: return L.text("browser.live.onMac")
            default: return L.text("browser.live.ended")
            }
        }
        if model.phase == .connecting { return L.text("browser.live.connecting") }
        if let words { return words.short }
        let place = L.text(model.mode == .takeover ? "browser.live.driving" : Self.standingKey(standing))
        guard let host = model.host else { return place }
        return "\(host) · \(place)"
    }

    static func standingKey(_ standing: BrowserLiveStanding) -> String {
        switch standing {
        case .working: "browser.live.watching"
        case .waitingForOwner: "browser.live.waiting"
        case .stopped: "browser.live.stopped"
        case .idle: "browser.live.idle"
        }
    }

    @ViewBuilder
    private var controls: some View {
        if standing.isUnderWay, let stop {
            Button(L.text("chat.stop")) {
                stop()
                Task { await model.letGo() }
            }
            .prominentButton(.secondary)
            .fixedSize()
            .accessibilityIdentifier("browser.live.stop")
        }
        if model.mode == .takeover {
            Button(L.text("browser.live.giveBackShort")) { Task { await model.giveBack() } }
                .prominentButton()
                .fixedSize()
                .accessibilityLabel(Text(L.text("browser.live.giveBack")))
                .accessibilityIdentifier("browser.live.giveBack")
        } else if !model.ended {
            Button(L.text("browser.live.takeOverShort")) { Task { await model.takeOver() } }
                .prominentButton()
                .fixedSize()
                .disabled(model.phase != .live || model.sight?.hasPicture == false)
                .accessibilityLabel(Text(L.text("browser.live.takeOver")))
                .accessibilityIdentifier("browser.live.takeOver")
        }
    }

    private var page: some View {
        GeometryReader { proxy in
            ZStack(alignment: .bottom) {
                RoundedRectangle(cornerRadius: DesignTokens.Chat.liveFrameRadius, style: .continuous)
                    .fill(Color.hmFill)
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
                    .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.liveFrameRadius, style: .continuous))
                } else {
                    BrowserSightView(model: model)
                }
                overlay
                if let ask = model.ask, !ask.isDialog, let anchor, anchor.ask == ask.id {
                    BrowserLiveAnswering(ask: ask, model: model)
                        .frame(width: anchor.rect.width, height: anchor.rect.height)
                        .position(x: anchor.rect.midX, y: anchor.rect.midY)
                        .id(ask.id)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onAppear { area = proxy.size }
            .onChange(of: proxy.size) { _, new in area = new }
        }
    }

    @ViewBuilder
    private var overlay: some View {
        if model.pageMoved {
            HStack(spacing: 10) {
                Text(L.text("browser.live.pageMoved"))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(L.text("browser.live.giveBack")) { Task { await model.giveBack() } }
                    .prominentButton()
                    .fixedSize()
                    .accessibilityIdentifier("browser.live.giveBackAfterMove")
            }
            .himawariCard(padding: EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 10))
            .padding(10)
        } else if model.mode == .view, model.frame != nil, let phase = model.sight?.phase, phase == .refused || phase == .needsYou, let words = model.words(at: .now) {
            Text(words.title)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmText)
                .himawariCard(padding: EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14))
                .padding(10)
                .allowsHitTesting(false)
                .accessibilityIdentifier("browser.sight.\(phase.rawValue)")
        } else if model.mode == .takeover, !privacySeen {
            Text(L.text("browser.live.privacy"))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmText)
                .himawariCard(padding: EdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 12))
                .padding(10)
                .allowsHitTesting(false)
                .accessibilityIdentifier("browser.live.privacy")
        }
    }

    private func act(_ action: BrowserLiveCanvas.Action) {
        if !privacySeen, model.mode == .takeover { privacySeen = true }
        Task {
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

struct BrowserLivePreview: View {
    let opening: BrowserLiveOpening
    let connect: BrowserLiveConnect
    let open: () -> Void
    @State private var model: BrowserLiveModel?
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        Group {
            if model?.onMac == true {
                Text(L.text("browser.live.onMac"))
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("browser.live.onMac")
            } else if let model {
                HStack(spacing: 8) {
                    BrowserSightClock(model: model) { words in
                        if let words {
                            Text(words.short)
                                .font(.footnote)
                                .foregroundStyle(Color.hmMuted)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("browser.sight.inChat")
                        }
                    }
                    thumbnail
                }
            } else {
                thumbnail
            }
        }
        .task(id: opening.id) {
            let preview = BrowserLiveModel(opening: BrowserLiveOpening(threadId: opening.threadId, runId: nil, browser: opening.browser, takeOver: false, waitsForBrowser: true), connect: connect, handBack: nil)
            model = preview
            await preview.run(size: BrowserLiveSize(width: DesignTokens.Chat.liveThumbWidth, height: DesignTokens.Chat.liveThumbHeight, scale: displayScale, quality: Int(DesignTokens.Chat.liveThumbQuality)))
        }
        .onDisappear { model?.close() }
    }

    private var thumbnail: some View {
        Button(action: open) {
            ZStack(alignment: .bottomTrailing) {
                RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius / 2, style: .continuous)
                    .fill(Color.hmFill)
                if let frame = model?.frame, let image = BrowserLiveView.decode(frame.image) {
                    image
                        .resizable()
                        .scaledToFill()
                        .frame(width: DesignTokens.Chat.liveThumbWidth, height: DesignTokens.Chat.liveThumbHeight)
                        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius / 2, style: .continuous))
                }
                Circle()
                    .fill(Color.hmText)
                    .frame(width: DesignTokens.Size.offlineDot, height: DesignTokens.Size.offlineDot)
                    .padding(3)
            }
            .frame(width: DesignTokens.Chat.liveThumbWidth, height: DesignTokens.Chat.liveThumbHeight)
            .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text(L.text("browser.live.open")))
        .accessibilityIdentifier("browser.live.preview")
    }
}
