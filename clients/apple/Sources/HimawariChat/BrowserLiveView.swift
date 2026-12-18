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
    @State private var typed = ""
    @State private var area: CGSize = .zero
    @State private var dragStart: CGPoint?
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dismiss) private var dismiss

    init(opening: BrowserLiveOpening, connect: @escaping BrowserLiveConnect, handBack: BrowserHandBack?) {
        _model = State(initialValue: BrowserLiveModel(opening: opening, connect: connect, handBack: handBack))
    }

    var body: some View {
        VStack(spacing: 10) {
            header
            banner
            page
            controls
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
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
    }

    private func size(_ quality: CGFloat) -> BrowserLiveSize {
        BrowserLiveSize(width: area.width, height: area.height, scale: displayScale, quality: Int(quality))
    }

    private var header: some View {
        HStack(spacing: 10) {
            GlassCircleButton(Text(L.text("browser.live.close")), size: DesignTokens.Size.minTapTarget, action: { dismiss() }) {
                Icon(.chevronDown, size: DesignTokens.IconSize.listRow)
            }
            .accessibilityIdentifier("browser.live.close")
            VStack(spacing: 2) {
                Text(L.text("browser.live.title"))
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                Text(subtitle)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            Color.clear.frame(width: DesignTokens.Size.minTapTarget, height: DesignTokens.Size.minTapTarget)
        }
        .padding(.top, 8)
    }

    private var subtitle: String {
        let place = L.text(model.opening.browser == .owner ? "browser.live.ownerPlace" : "browser.live.publicPlace")
        guard let host = model.host else { return place }
        return "\(host) · \(place)"
    }

    @ViewBuilder
    private var banner: some View {
        let driving = model.mode == .takeover
        HStack(spacing: 10) {
            if driving {
                Icon(.handStop, size: DesignTokens.IconSize.listRow)
                    .foregroundStyle(Color.hmText)
            } else {
                Circle()
                    .fill(Color.hmText)
                    .frame(width: DesignTokens.Size.offlineDot, height: DesignTokens.Size.offlineDot)
                    .accessibilityHidden(true)
            }
            Text(bannerText)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(driving ? Color.hmText : Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .himawariCard(padding: EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(driving ? "browser.live.driving" : "browser.live.watching")
    }

    private var bannerText: String {
        switch model.notice {
        case let .controlEnding(seconds): return L.format("browser.live.ending", String(seconds))
        case .timeLimit: return L.text("browser.live.timeLimit")
        case .takenElsewhere: return L.text("browser.live.takenElsewhere")
        case .refused where model.mode == .view: return L.text("browser.live.notYours")
        default: break
        }
        if case let .ended(reason) = model.phase {
            switch reason {
            case "BROWSER_NO_PAGE": return L.text("browser.live.noPage")
            case BrowserLiveModel.onMacReason: return L.text("browser.live.onMac")
            default: return L.text("browser.live.ended")
            }
        }
        if model.phase == .connecting { return L.text("browser.live.connecting") }
        return L.text(model.mode == .takeover ? "browser.live.driving" : "browser.live.watching")
    }

    private var page: some View {
        GeometryReader { proxy in
            ZStack {
                RoundedRectangle(cornerRadius: DesignTokens.Chat.liveFrameRadius, style: .continuous)
                    .fill(Color.hmFill)
                if let frame = model.frame, let image = Self.decode(frame.image) {
                    let shown = Self.fitted(frame: frame, in: proxy.size)
                    image
                        .resizable()
                        .scaledToFit()
                        .frame(width: shown.width, height: shown.height)
                        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.liveFrameRadius, style: .continuous))
                        .gesture(pointer(shown))
                        .accessibilityElement()
                        .accessibilityLabel(Text(L.format("browser.live.pageLabel", model.host ?? "")))
                        .accessibilityIdentifier("browser.live.page")
                } else if !model.ended {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onAppear { area = proxy.size }
            .onChange(of: proxy.size) { _, new in area = new }
        }
    }

    private func pointer(_ shown: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .local)
            .onChanged { value in
                if dragStart == nil { dragStart = value.startLocation }
            }
            .onEnded { value in
                defer { dragStart = nil }
                guard shown.width > 0, shown.height > 0 else { return }
                let x = value.startLocation.x / shown.width
                let y = value.startLocation.y / shown.height
                let dx = -value.translation.width / shown.width
                let dy = -value.translation.height / shown.height
                if abs(value.translation.width) < DesignTokens.Size.offlineDot, abs(value.translation.height) < DesignTokens.Size.offlineDot {
                    Task { await model.tap(x: x, y: y) }
                } else {
                    Task { await model.scroll(x: x, y: y, dx: dx, dy: dy) }
                }
            }
    }

    @ViewBuilder
    private var controls: some View {
        if model.mode == .takeover {
            HStack(spacing: 8) {
                TextField(L.text("browser.live.typeHint"), text: $typed)
                    .hmType(DesignTokens.TypeScale.body)
                    .textFieldStyle(.roundedBorder)
                    .submitLabel(.send)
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
            Button(L.text("browser.live.giveBack")) { Task { await model.giveBack() } }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .buttonSizing(.flexible)
                .accessibilityIdentifier("browser.live.giveBack")
        } else if !model.ended {
            Button(L.text("browser.live.takeOver")) { Task { await model.takeOver() } }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .buttonSizing(.flexible)
                .disabled(model.phase != .live)
                .accessibilityIdentifier("browser.live.takeOver")
        }
    }

    private func sendTyped() {
        let text = typed
        typed = ""
        Task { await model.type(text) }
    }

    static func fitted(frame: BrowserLiveFrame, in area: CGSize) -> CGSize {
        guard frame.width > 0, frame.height > 0, area.width > 0, area.height > 0 else { return .zero }
        let scale = min(area.width / CGFloat(frame.width), area.height / CGFloat(frame.height))
        return CGSize(width: CGFloat(frame.width) * scale, height: CGFloat(frame.height) * scale)
    }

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
            } else {
                thumbnail
            }
        }
        .task(id: opening.id) {
            let preview = BrowserLiveModel(opening: BrowserLiveOpening(threadId: opening.threadId, runId: nil, browser: opening.browser, takeOver: false), connect: connect, handBack: nil)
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
