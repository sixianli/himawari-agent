#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

public enum BrowserSliderDemo {
    static let computerPage = [1280.0, 720]
    static let cardPlace = [460.0, 162, 360, 395]
    static let trackPlace = [476.0, 465, 328, 40]
    static let knobWidth: CGFloat = 48

    static let page = CGSize(width: computerPage[0], height: computerPage[1])
    static let card = rect(cardPlace)
    static let track = rect(trackPlace)

    private static func rect(_ place: [Double]) -> CGRect {
        CGRect(x: place[0], y: place[1], width: place[2], height: place[3])
    }

    @MainActor
    public static func view() -> some View {
        GeometryReader { proxy in
            BrowserLiveView(
                opening: BrowserLiveOpening(threadId: "demo", runId: nil, browser: .public, takeOver: false),
                connect: { _, _, _ in await BrowserSliderDemoChannel() },
                handBack: nil,
                standing: .working,
                room: proxy.size,
                stop: nil,
                close: {}
            )
        }
    }

    @MainActor
    static func picture(slid: CGFloat, pressed: CGFloat?) -> Data {
        let words = pressed.map { "\(Int($0.rounded())) px" } ?? " "
        let view = ZStack(alignment: .topLeading) {
            Color.hmSurface
            Color.hmFill
            Color.hmSurface
                .frame(width: card.width, height: card.height)
                .offset(x: card.minX, y: card.minY)
            Text(words)
                .hmType(DesignTokens.TypeScale.title1)
                .foregroundStyle(Color.hmText)
                .offset(x: track.minX, y: card.minY)
            Color.hmFill
                .frame(width: track.width, height: track.height)
                .offset(x: track.minX, y: track.minY)
            Color.hmText
                .frame(width: knobWidth, height: track.height)
                .offset(x: track.minX + slid, y: track.minY)
        }
        .frame(width: page.width, height: page.height)
        return BrowserSightDemo.jpeg(view, scale: 1)
    }
}

@MainActor
private final class BrowserSliderDemoChannel: BrowserLiveChannel {
    private nonisolated let events: AsyncStream<BrowserLiveEvent>
    private nonisolated let feed: AsyncStream<BrowserLiveEvent>.Continuation
    private var slid: CGFloat = 0
    private var held: CGFloat?
    private var pressed: CGFloat?

    init() {
        (events, feed) = AsyncStream.makeStream()
        feed.yield(.sight(BrowserSight(phase: .shown, site: BrowserSightDemo.site)))
        show()
    }

    func send(_ command: BrowserLiveCommand) async throws {
        switch command {
        case let .control(mode):
            feed.yield(.control(mode: mode, secondsLeft: nil, reason: nil))
        case let .press(phase, x, y):
            press(phase, CGPoint(x: x * BrowserSliderDemo.page.width, y: y * BrowserSliderDemo.page.height))
            show()
        default:
            break
        }
    }

    private func press(_ phase: BrowserLivePress, _ point: CGPoint) {
        let track = BrowserSliderDemo.track
        switch phase {
        case .down:
            let knob = CGRect(x: track.minX + slid, y: track.minY, width: BrowserSliderDemo.knobWidth, height: track.height)
            pressed = point.x - knob.midX
            held = knob.contains(point) ? point.x - slid : nil
        case .move:
            if let held { slid = min(max(point.x - held, 0), track.width - BrowserSliderDemo.knobWidth) }
        case .up:
            held = nil
        }
    }

    private func show() {
        let picture = BrowserSliderDemo.picture(slid: slid, pressed: pressed)
        let frame = #"{"type":"frame","data":"\#(picture.base64EncodedString())","width":\#(Int(BrowserSliderDemo.page.width)),"height":\#(Int(BrowserSliderDemo.page.height)),"url":"https://\#(BrowserSightDemo.site)/"}"#
        if let event = BrowserLiveEvent.decode(Data(frame.utf8)) { feed.yield(event) }
    }

    nonisolated func receive() async throws -> BrowserLiveEvent? {
        for await event in events { return event }
        return nil
    }

    nonisolated func close() {
        feed.finish()
    }
}
#endif
