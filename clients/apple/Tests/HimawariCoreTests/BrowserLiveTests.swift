import Foundation
import Testing
@testable import HimawariCore

@Suite struct BrowserLiveTests {
    @Test func readsEveryMessageTheBrowserSendsAndSkipsWhatItDoesNotKnow() {
        let jpeg = Data([0xFF, 0xD8, 0xFF])
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"ready","mode":"view","page":{"url":"https://example.com/"}}"#.utf8)) == .ready(mode: .view, url: "https://example.com/"))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"frame","mimeType":"image/jpeg","data":"\#(jpeg.base64EncodedString())","width":390,"height":844,"url":"https://example.com/a"}"#.utf8)) == .frame(BrowserLiveFrame(image: jpeg, width: 390, height: 844, url: "https://example.com/a")))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"control","mode":"takeover","secondsLeft":600}"#.utf8)) == .control(mode: .takeover, secondsLeft: 600, reason: nil))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"control","mode":"view","reason":"time_limit"}"#.utf8)) == .control(mode: .view, secondsLeft: nil, reason: "time_limit"))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"notice","reason":"control_ending","secondsLeft":60}"#.utf8)) == .controlEnding(secondsLeft: 60))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"refused","reason":"BROWSER_NOT_IN_CONTROL"}"#.utf8)) == .refused(reason: "BROWSER_NOT_IN_CONTROL"))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"end","reason":"BROWSER_NO_PAGE"}"#.utf8)) == .ended(reason: "BROWSER_NO_PAGE"))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"frame","data":"not base64!","width":1,"height":1}"#.utf8)) == nil)
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"something-new"}"#.utf8)) == nil)
    }

    @Test func readsWhereToZoomFromTheSpotHimawariPointedAtAndFromTheTextBoxThatHasFocus() {
        let box = BrowserLiveBox(x: 0.5, y: 0.25, width: 0.25, height: 0.125)
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"spot","box":{"x":0.5,"y":0.25,"width":0.25,"height":0.125}}"#.utf8)) == .spot(box))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"focus","editable":true,"box":{"x":0.5,"y":0.25,"width":0.25,"height":0.125}}"#.utf8)) == .focus(editable: true, box: box))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"focus","editable":false}"#.utf8)) == .focus(editable: false, box: nil))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"spot","box":{"x":0.5,"y":0.25,"width":0,"height":0.125}}"#.utf8)) == nil)
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"spot"}"#.utf8)) == nil)
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"focus","box":{"x":0,"y":0,"width":1,"height":1}}"#.utf8)) == nil)
    }

    @Test func aHeldFingerGoesToThePageAsPressMoveAndLiftAndATakeOverCanNameTheSpot() throws {
        func object(_ command: BrowserLiveCommand) throws -> [String: Any] {
            try #require(try JSONSerialization.jsonObject(with: command.encoded()) as? [String: Any])
        }
        let down = try object(.press(.down, x: 0.2, y: -3))
        #expect(down["type"] as? String == "press")
        #expect(down["phase"] as? String == "down")
        #expect((down["x"] as? NSNumber)?.doubleValue == 0.2)
        #expect((down["y"] as? NSNumber)?.doubleValue == 0)
        #expect(try object(.press(.up, x: 2, y: 0.5))["phase"] as? String == "up")
        let takeOver = try object(.takeOver(spot: "f1e3"))
        #expect(takeOver["type"] as? String == "control")
        #expect(takeOver["mode"] as? String == "takeover")
        #expect(takeOver["spot"] as? String == "f1e3")
    }

    @Test func sendsOnlyWhatTheBrowserAcceptsAndKeepsPointsInsideThePage() throws {
        func object(_ command: BrowserLiveCommand) throws -> [String: Any] {
            try #require(try JSONSerialization.jsonObject(with: command.encoded()) as? [String: Any])
        }
        func numbers(_ command: BrowserLiveCommand, _ keys: [String]) throws -> [Double?] {
            let found = try object(command)
            return keys.map { (found[$0] as? NSNumber)?.doubleValue }
        }
        #expect(try object(.ack)["type"] as? String == "ack")
        #expect(try object(.control(.takeover))["mode"] as? String == "takeover")
        #expect(try object(.tap(x: 0.5, y: 1.4))["type"] as? String == "tap")
        #expect(try numbers(.tap(x: 0.5, y: 1.4), ["x", "y"]) == [0.5, 1])
        #expect(try numbers(.scroll(x: -1, y: 0.2, dx: 0, dy: 30), ["x", "y", "dx", "dy"]) == [0, 0.2, 0, 10])
        #expect(try object(.key(.enter))["key"] as? String == "Enter")
        let long = String(repeating: "字", count: BrowserLiveCommand.textLimit + 5)
        #expect(try object(.text(long))["text"] as? String == String(long.prefix(BrowserLiveCommand.textLimit)))
        #expect(try numbers(.frame(BrowserLiveSize(width: 100, height: 200, scale: 2, quality: 70)), ["maxWidth", "maxHeight", "quality"]) == [200, 400, 70])
    }

    @Test func asksForFramesThatFitTheScreenWithinWhatTheServerAllows() {
        let phone = BrowserLiveSize(width: 366, height: 600, scale: 3, quality: 70)
        #expect(phone == BrowserLiveSize(width: 1098, height: 1800, scale: 1, quality: 70))
        let tiny = BrowserLiveSize(width: 10, height: 10, scale: 1, quality: 0)
        #expect(tiny.maxWidth == BrowserLiveSize.range.lowerBound)
        #expect(tiny.quality == 1)
        let huge = BrowserLiveSize(width: 3000, height: 3000, scale: 3, quality: 500)
        #expect(huge.maxHeight == BrowserLiveSize.range.upperBound)
        #expect(huge.quality == 100)
    }

    @Test func aBrowserStepSaysWhichBrowserItUsedSoTheChatCanShowThatOne() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "browser", occurredAt: at, input: #"{"action":"open","browser":"owner","url":"https://www.bilibili.com"}"#),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-2", kind: .tool, phase: .started, name: "browser", occurredAt: at, input: #"{"action":"open","url":"https://example.com"}"#),
            ExecutionRecord(id: "c", sequence: 3, itemId: "call-3", kind: .tool, phase: .started, name: "web_search", occurredAt: at, input: #"{"browser":"owner"}"#),
        ]
        #expect(ProcessLine.steps(from: records).map(\.browser) == [.owner, .public, nil])
    }

    @Test func aHandOverCardNamesItsBrowserAndOtherCardsHaveNone() throws {
        let plain = #"{"displayTitle":"发邮件","bodyPreview":null,"askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null}"#
        let handOver = #"{"displayTitle":"需要你来一下","bodyPreview":"滑块验证要你本人来","askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null,"handOver":{"browser":"owner"}}"#
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(plain.utf8)).handOver == nil)
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(handOver.utf8)).handOver?.browser == .owner)
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(handOver.utf8)).handOver?.signIn == nil)
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(handOver.utf8)).handOver?.spot == nil)
        let pointing = #"{"displayTitle":"需要你来一下","bodyPreview":"拖滑块","askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null,"handOver":{"browser":"public","spot":"e7","signIn":null}}"#
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(pointing.utf8)).handOver?.spot == "e7")
    }

    @Test func aHandOverCardThatAsksForALoginNamesTheSiteAndTheBoxes() throws {
        let asking = #"{"displayTitle":"需要你来一下","bodyPreview":"保险箱里没有哔哩哔哩","askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null,"handOver":{"browser":"owner","signIn":{"host":"passport.bilibili.com","fields":["username","password"]}}}"#
        let notAsking = #"{"displayTitle":"需要你来一下","bodyPreview":"拖滑块","askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null,"handOver":{"browser":"owner","signIn":null}}"#
        let signIn = try JSONDecoder().decode(PendingApproval.Display.self, from: Data(asking.utf8)).handOver?.signIn
        #expect(signIn?.host == "passport.bilibili.com")
        #expect(signIn?.fields == [.username, .password])
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(notAsking.utf8)).handOver?.signIn == nil)
    }

    @Test func openingFromACardNamesTheCardSoItsPageIsLoadedAgain() {
        let size = BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)
        func query(_ card: String?) -> [String] {
            let opening = BrowserLiveOpening(threadId: "thread", runId: "run", browser: .public, takeOver: true, card: card)
            return DeviceAPI.browserLiveRequest(opening, size: size).query.map { "\($0.name)=\($0.value ?? "")" }
        }
        #expect(query("apr:1") == ["browser=public", "card=apr:1", "maxHeight=844", "maxWidth=390", "quality=50"])
        #expect(query(nil) == ["browser=public", "maxHeight=844", "maxWidth=390", "quality=50"])
    }

    @Test func theOwnerSeesWhichSitesKeepThingsAndClearsOneOrAllOfThem() async throws {
        let kept = #"{"sites":[{"host":"shop.example","usedAt":"2026-12-22T04:10:00.000Z"},{"host":"seats.example","usedAt":"2026-12-21T04:10:00.000Z"}]}"#
        let one = #"{"sites":[{"host":"seats.example","usedAt":"2026-12-21T04:10:00.000Z"}]}"#
        let exchange = RecordingExchange([kept, one, #"{"sites":[]}"#].map { HTTPExchangeResponse(status: 200, body: Data($0.utf8)) })
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let api = DeviceAPI(http: http)
        #expect(try await api.browserKeptSites().map(\.host) == ["shop.example", "seats.example"])
        #expect(try await api.clearBrowserKeptSites(.site("shop.example")) == [BrowserKeptSite(host: "seats.example", usedAt: "2026-12-21T04:10:00.000Z")])
        #expect(try await api.clearBrowserKeptSites(.everything).isEmpty)
        #expect(exchange.requests.map { $0.url?.path } == ["/api/device/v1/browser/kept-sites", "/api/device/v1/browser/kept-sites/clear", "/api/device/v1/browser/kept-sites/clear"])
        #expect(exchange.requests.dropFirst().map { String(decoding: $0.httpBody ?? Data(), as: UTF8.self) } == [#"{"host":"shop.example"}"#, #"{"everything":true}"#])
    }

    @Test func signedInSitesDecodeFromTheServerList() throws {
        let body = #"{"sites":[{"host":"www.bilibili.com","signedInAt":"2026-12-13T00:12:00.000Z"}]}"#
        struct Sites: Decodable { let sites: [BrowserSignedInSite] }
        #expect(try JSONDecoder().decode(Sites.self, from: Data(body.utf8)).sites == [BrowserSignedInSite(host: "www.bilibili.com", signedInAt: "2026-12-13T00:12:00.000Z")])
    }
}
