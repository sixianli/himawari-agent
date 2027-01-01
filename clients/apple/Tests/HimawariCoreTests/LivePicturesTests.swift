import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

private struct Unreadable: Error {}

private struct Shot: LivePicture {
    let name: String
    var takenAt = Date(timeIntervalSince1970: 1_800_000_000)
    var width = 600
    var height = 800
    var scale = 0.5
    var up = PictureSide.up
    var shade: UInt8 = 120
    var words: [PictureLine] = []
    var readable = true
    var beforeWords: @Sendable () async -> Void = {}

    var glimpse: PictureGlimpse { Self.scene(shade) }

    static func scene(_ middle: UInt8) -> PictureGlimpse {
        var shades = [UInt8](repeating: 60, count: PictureGlimpse.side * PictureGlimpse.side)
        shades[PictureGlimpse.side * 16 + 16] = middle
        return PictureGlimpse(shades: shades)!
    }

    func readWords() async throws -> [PictureLine] {
        await beforeWords()
        guard readable else { throw Unreadable() }
        return words
    }

    func jpeg(covering areas: [PictureArea]) throws -> Data {
        Data("\(name) covering \(areas.count)".utf8)
    }
}

private actor Desk: LivePictureServer {
    private(set) var shown: [String] = []
    private(set) var covered: [[PictureArea]] = []
    private(set) var askedAbout: [[PictureLine]] = []
    private(set) var told: [PictureViewState] = []
    private(set) var waits: [TimeInterval] = []
    private var secrets: [PictureArea]
    private var refusals: [Int]

    init(secrets: [PictureArea] = [], refusals: [Int] = []) {
        self.secrets = secrets
        self.refusals = refusals
    }

    func secrets(in lines: [PictureLine], of picture: LivePicture, callId: String) async throws -> [PictureArea] {
        askedAbout.append(lines)
        return secrets
    }

    func show(_ jpeg: Data, label: LivePictureLabel) async throws {
        if !refusals.isEmpty { throw DeviceAPIError.server(status: refusals.removeFirst(), code: nil) }
        shown.append(String(decoding: jpeg, as: UTF8.self))
        covered.append(label.covered)
    }

    func hear(_ state: PictureViewState) { told.append(state) }
    func wait(_ seconds: TimeInterval) { waits.append(seconds) }
}

private actor Gate {
    private var waiting: CheckedContinuation<Void, Never>?
    private var arrived: CheckedContinuation<Void, Never>?
    private var isHere = false

    func hold() async {
        isHere = true
        arrived?.resume()
        arrived = nil
        await withCheckedContinuation { waiting = $0 }
    }

    func someoneWaits() async {
        if !isHere { await withCheckedContinuation { arrived = $0 } }
    }

    func open() {
        waiting?.resume()
        waiting = nil
    }
}

@Suite struct LivePicturesTests {
    private static let password = PictureLine(text: "WiFi 密码 sunflower", x: 40, y: 60, width: 300, height: 30)

    private func sender(_ desk: Desk) -> LivePictureSender {
        LivePictureSender(
            callId: "0b8f6f0e-3c0e-4d1a-9a55-5d2f6f0c1a2b",
            server: desk,
            tell: { await desk.hear($0) },
            now: { Date(timeIntervalSince1970: 1_800_000_000) },
            pause: { await desk.wait($0) }
        )
    }

    private func offer(_ shots: [Shot], to sender: LivePictureSender) async -> [LivePictureSender.News] {
        var heard: [LivePictureSender.News] = []
        var news = sender.news.makeAsyncIterator()
        for shot in shots {
            await sender.offer(shot)
            if let next = await news.next() { heard.append(next) }
        }
        return heard
    }

    @Test func aPasswordIsCoveredBeforeThePictureLeavesThePhone() async {
        let area = PictureArea(x: 30, y: 50, width: 320, height: 50)
        let desk = Desk(secrets: [area])
        let heard = await offer([Shot(name: "note", words: [Self.password])], to: sender(desk))
        #expect(heard == [.seen(covered: 1)])
        #expect(await desk.askedAbout == [[Self.password]])
        #expect(await desk.shown == ["note covering 1"])
        #expect(await desk.covered == [[area]])
    }

    @Test func aPictureWithoutWordsIsSentWithoutAskingAboutSecrets() async {
        let desk = Desk()
        _ = await offer([Shot(name: "flower")], to: sender(desk))
        #expect(await desk.askedAbout.isEmpty)
        #expect(await desk.shown == ["flower covering 0"])
    }

    @Test func aPictureWhoseWordsWereNotReadNeverLeavesThePhone() async {
        let desk = Desk()
        let heard = await offer([Shot(name: "blurred", readable: false), Shot(name: "sharp")], to: sender(desk))
        #expect(heard == [.trouble, .seen(covered: 0)])
        #expect(await desk.shown == ["sharp covering 0"])
        #expect(await desk.waits == [3])
    }

    @Test func aSceneThatDoesNotMoveIsSentOnce() async {
        let desk = Desk()
        let sender = sender(desk)
        _ = await offer([Shot(name: "first")], to: sender)
        await sender.offer(Shot(name: "same"))
        await sender.settled()
        #expect(await desk.shown == ["first covering 0"])
        #expect(await desk.told == [.unchanged])
        await sender.offer(Shot(name: "moved", shade: 200))
        await sender.settled()
        #expect(await desk.shown == ["first covering 0", "moved covering 0"])
    }

    @Test func whileOnePictureIsReadOnlyTheNewestOfTheRestIsKept() async {
        let desk = Desk()
        let sender = sender(desk)
        let gate = Gate()
        await sender.offer(Shot(name: "slow", beforeWords: { await gate.hold() }))
        await gate.someoneWaits()
        await sender.offer(Shot(name: "skipped", shade: 160))
        await sender.offer(Shot(name: "newest", shade: 220))
        await gate.open()
        await sender.settled()
        #expect(await desk.shown == ["slow covering 0", "newest covering 0"])
        #expect(await desk.waits == [1])
    }

    @Test func nothingLeavesThePhoneAfterStopping() async {
        let desk = Desk()
        let sender = sender(desk)
        let gate = Gate()
        await sender.offer(Shot(name: "half read", beforeWords: { await gate.hold() }))
        await gate.someoneWaits()
        async let stopping: Void = sender.stop()
        while await desk.told.isEmpty { await Task.yield() }
        await gate.open()
        await stopping
        await sender.offer(Shot(name: "later", shade: 250))
        await sender.settled()
        #expect(await desk.shown.isEmpty)
        #expect(await desk.told == [.closed, .closed])
    }

    @Test(arguments: [409, 503])
    func aServerThatCannotLookEndsTheSending(status: Int) async {
        let desk = Desk(refusals: [status])
        let sender = sender(desk)
        #expect(await offer([Shot(name: "one")], to: sender) == [.refused])
        await sender.offer(Shot(name: "two", shade: 240))
        await sender.settled()
        #expect(await desk.shown.isEmpty)
    }

    @Test func aPictureThatFailedOnTheWayIsSentAgainThoughNothingMoved() async {
        let desk = Desk(refusals: [500])
        let heard = await offer([Shot(name: "lost"), Shot(name: "again")], to: sender(desk))
        #expect(heard == [.trouble, .seen(covered: 0)])
        #expect(await desk.shown == ["again covering 0"])
    }

    @Test func brighteningTheWholeRoomIsNotANewSceneButOneSmallSpotIs() throws {
        let count = PictureGlimpse.side * PictureGlimpse.side
        let room = try #require(PictureGlimpse(shades: (0 ..< count).map { UInt8(40 + $0 % 100) }))
        let lamp = try #require(PictureGlimpse(shades: (0 ..< count).map { UInt8(70 + $0 % 100) }))
        #expect(!lamp.looksDifferent(from: room))
        #expect(Shot.scene(60).looksDifferent(from: Shot.scene(75)))
        #expect(!Shot.scene(60).looksDifferent(from: Shot.scene(66)))
        #expect(PictureGlimpse(shades: [1, 2, 3]) == nil)
    }

    @Test func theRequestsAreTheOnesTheServerReads() async throws {
        let exchange = RecordingExchange([
            HTTPExchangeResponse(status: 200, body: Data(#"{"covered":[{"x":30,"y":50,"width":320,"height":50}]}"#.utf8)),
            HTTPExchangeResponse(status: 204, body: Data()),
        ])
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let api = DeviceAPI(http: http)
        let long = PictureLine(text: String(repeating: "长", count: 2_001) + "\u{7}", x: 1, y: 2, width: 3, height: 4)
        let callId = "0b8f6f0e-3c0e-4d1a-9a55-5d2f6f0c1a2b"
        let shot = Shot(name: "note", takenAt: Date(timeIntervalSince1970: 1_800_000_000.25), scale: 0.0125)
        let covered = try await api.secrets(in: [Self.password, long], of: shot, callId: callId)
        #expect(covered == [PictureArea(x: 30, y: 50, width: 320, height: 50)])
        let label = LivePictureLabel(callId: callId, picture: shot, covered: covered + [PictureArea(x: 0, y: 0, width: 5, height: 6)])
        try await api.show(Data([0xFF, 0xD8]), label: label)

        #expect(exchange.requests.map { $0.url?.path } == ["/api/device/v1/voice/pictures/words", "/api/device/v1/voice/pictures"])
        let asked = try JSONSerialization.jsonObject(with: try #require(exchange.requests[0].httpBody)) as? [String: Any]
        let lines = try #require(asked?["lines"] as? [[String: Any]])
        #expect(Set(asked?.keys.map { $0 } ?? []) == ["width", "height", "lines", "shownIn"])
        let shownIn = asked?["shownIn"] as? [String: Any]
        #expect(shownIn?["call"] as? String == callId)
        #expect(shownIn?["at"] as? Int == 1_800_000_000_250)
        #expect(lines.map { ($0["text"] as? String)?.count } == [Self.password.text.count, 2_000, 2])
        #expect(lines[2]["text"] as? String == "长 ")
        #expect(exchange.requests[1].value(forHTTPHeaderField: "Content-Type") == "image/jpeg")
        #expect(exchange.requests[1].url?.query == "call=0b8f6f0e-3c0e-4d1a-9a55-5d2f6f0c1a2b&at=1800000000250&width=600&height=800&scale=0.012500&up=up&covered=30%2C50%2C320%2C50%3B0%2C0%2C5%2C6")
        #expect(LivePictureLabel(callId: "x", picture: Shot(name: "whole", scale: 1), covered: []).query.first { $0.name == "scale" }?.value == "1")
        let screen = ScreenPicture(Shot(name: "screen"), seenAt: Date(timeIntervalSince1970: 9))
        let screenLabel = LivePictureLabel(callId: "x", picture: screen, covered: []).query
        #expect(screenLabel.first { $0.name == "shows" }?.value == "screen")
        #expect(screenLabel.first { $0.name == "at" }?.value == "9000")
    }
}
