#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

public enum BrowserSightDemo {
    public enum Scene: Sendable {
        case opening
        case unanswered
        case refused
        case working
    }

    static let site = "fruit.example"
    static let pixelsPerPoint = 3
    static let address = "https://\(site)/order"

    @MainActor
    static func ownPage(_ address: URL) -> PhoneBrowser {
        PhoneBrowser(address) { web in
            web.loadSimulatedRequest(URLRequest(url: address), responseHTML: "<meta name=viewport content='width=device-width'><title>Fruit</title><h1>水果店 \(address.absoluteString)</h1>")
        }
    }

    @MainActor
    public static func view(_ scene: Scene) -> some View {
        page(scene)
    }

    @MainActor
    public static func onPhone() -> some View {
        var opened = page(.refused)
        opened.startsOnPhone = true
        return opened
    }

    @MainActor
    private static func page(_ scene: Scene) -> DemoPage {
        DemoPage(model: BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "demo", runId: nil, takeOver: false),
            connect: { _, size in
                BrowserSightDemoChannel(scene: scene, page: size, picture: await drawn(scene == .refused ? "403" : "🍎 🍐 🍑", size))
            },
            handBack: nil
        ), standing: scene == .working ? .working : .idle)
    }

    struct DemoPage: View {
        @State var model: BrowserLiveModel
        @State private var phone: PhoneBrowser?
        let standing: BrowserLiveStanding
        var startsOnPhone = false

        var body: some View {
            shown.task {
                if startsOnPhone, let address = URL(string: BrowserSightDemo.address) { phone = BrowserSightDemo.ownPage(address) }
            }
        }

        @ViewBuilder
        private var shown: some View {
            if let phone {
                BrowserPhoneView(browser: phone, bottomInset: DesignTokens.Size.composerBottom, close: {}, backToCloud: { self.phone = nil }, give: { _ in })
                    .ignoresSafeArea(.container, edges: .bottom)
            } else {
                BrowserLiveView(model: model, standing: standing, saying: nil, bottomInset: DesignTokens.Size.composerBottom, close: {}, resume: nil, card: nil, openOnPhone: { phone = BrowserSightDemo.ownPage($0) })
                    .ignoresSafeArea(.container, edges: .bottom)
            }
        }
    }

    @MainActor
    private static func drawn(_ words: String, _ size: BrowserLiveSize) -> Data {
        let view = Text(words)
            .hmType(DesignTokens.TypeScale.title1)
            .foregroundStyle(Color.hmText)
            .frame(width: CGFloat(size.maxWidth / pixelsPerPoint), height: CGFloat(size.maxHeight / pixelsPerPoint))
            .background(Color.hmSurface)
        return jpeg(view, scale: CGFloat(pixelsPerPoint))
    }

    @MainActor
    static func jpeg(_ view: some View, scale: CGFloat) -> Data {
        let renderer = ImageRenderer(content: view)
        renderer.scale = scale
        let data = NSMutableData()
        guard let image = renderer.cgImage,
              let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return Data() }
        CGImageDestinationAddImage(destination, image, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }
}

private actor BrowserSightDemoChannel: BrowserLiveChannel {
    private let events: AsyncStream<BrowserLiveEvent>
    private nonisolated let feed: AsyncStream<BrowserLiveEvent>.Continuation
    private nonisolated let page: BrowserLiveSize
    private nonisolated let picture: Data

    init(scene: BrowserSightDemo.Scene, page: BrowserLiveSize, picture: Data) {
        self.page = page
        self.picture = picture
        (events, feed) = AsyncStream.makeStream()
        switch scene {
        case .opening:
            feed.yield(.sight(BrowserSight(phase: .opening, site: BrowserSightDemo.site, waited: 9, slowAfter: 8)))
        case .unanswered:
            feed.yield(.sight(BrowserSight(phase: .unanswered, site: BrowserSightDemo.site, waited: 30, attempt: 2, url: BrowserSightDemo.address)))
        case .refused:
            feed.yield(.sight(BrowserSight(phase: .refused, site: BrowserSightDemo.site, shape: .phone, url: BrowserSightDemo.address)))
            show()
        case .working:
            feed.yield(.sight(BrowserSight(phase: .shown, site: BrowserSightDemo.site, shape: .phone)))
            show()
        }
    }

    private nonisolated func show() {
        let frame = #"{"type":"frame","data":"\#(picture.base64EncodedString())","width":\#(page.maxWidth / BrowserSightDemo.pixelsPerPoint),"height":\#(page.maxHeight / BrowserSightDemo.pixelsPerPoint),"url":"https://\#(BrowserSightDemo.site)/"}"#
        if let event = BrowserLiveEvent.decode(Data(frame.utf8)) { feed.yield(event) }
    }

    func send(_ command: BrowserLiveCommand) async throws {
        switch command {
        case let .control(mode):
            feed.yield(.control(mode: mode, secondsLeft: nil, reason: nil))
            feed.yield(.sight(BrowserSight(phase: .shown, site: BrowserSightDemo.site, shape: .phone, himawariWaits: mode == .takeover)))
        case let .shape(_, desk):
            feed.yield(.sight(BrowserSight(phase: .shown, site: BrowserSightDemo.site, shape: desk ? .desk : .phone)))
        case .openAgain:
            feed.yield(.sight(BrowserSight(phase: .opening, site: BrowserSightDemo.site, slowAfter: 8)))
            try await Task.sleep(for: .seconds(2))
            feed.yield(.sight(BrowserSight(phase: .shown, site: BrowserSightDemo.site, shape: .phone)))
            show()
        default:
            break
        }
    }

    func receive() async throws -> BrowserLiveEvent? {
        for await event in events { return event }
        return nil
    }

    nonisolated func close() {
        feed.finish()
    }
}
#endif
