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
    }

    static let site = "fruit.example"
    static let pixelsPerPoint = 3

    @MainActor
    public static func view(_ scene: Scene) -> some View {
        GeometryReader { proxy in
            BrowserLiveView(
                opening: BrowserLiveOpening(threadId: "demo", runId: nil, browser: .public, takeOver: false),
                connect: { _, _, size in
                    BrowserSightDemoChannel(scene: scene, page: size, picture: await drawn(scene == .refused ? "403" : "🍎 🍐 🍑", size))
                },
                handBack: nil,
                standing: .working,
                room: proxy.size,
                stop: nil,
                close: {}
            )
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
            feed.yield(.sight(BrowserSight(phase: .unanswered, site: BrowserSightDemo.site, waited: 30, attempt: 2)))
        case .refused:
            feed.yield(.sight(BrowserSight(phase: .refused, site: BrowserSightDemo.site)))
            show()
        }
    }

    private nonisolated func show() {
        let frame = #"{"type":"frame","data":"\#(picture.base64EncodedString())","width":\#(page.maxWidth),"height":\#(page.maxHeight),"url":"https://\#(BrowserSightDemo.site)/"}"#
        if let event = BrowserLiveEvent.decode(Data(frame.utf8)) { feed.yield(event) }
    }

    func send(_ command: BrowserLiveCommand) async throws {
        guard command == .openAgain else { return }
        feed.yield(.sight(BrowserSight(phase: .opening, site: BrowserSightDemo.site, slowAfter: 8)))
        try await Task.sleep(for: .seconds(2))
        feed.yield(.sight(BrowserSight(phase: .shown, site: BrowserSightDemo.site)))
        show()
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
