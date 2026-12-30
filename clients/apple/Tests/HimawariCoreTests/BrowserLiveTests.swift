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

    @Test func readsWhatTheBrowserSaysItIsDoingAndHowLongItHasWaited() {
        func sight(_ state: String) -> BrowserSight? {
            guard case let .sight(sight) = BrowserLiveEvent.decode(Data(#"{"type":"state","state":\#(state)}"#.utf8)) else { return nil }
            return sight
        }
        #expect(sight(#"{"phase":"opening","site":"google.com","ms":9500,"attempt":2,"slowMs":8000,"driver":null}"#) == BrowserSight(phase: .opening, site: "google.com", waited: 9.5, attempt: 2, slowAfter: 8))
        #expect(sight(#"{"phase":"failed","site":"nowhere.example","why":"no_such_site","ms":120,"attempt":1,"slowMs":8000,"driver":"himawari"}"#) == BrowserSight(phase: .failed, site: "nowhere.example", waited: 0.12, slowAfter: 8, why: "no_such_site"))
        #expect(sight(#"{"phase":"shown","site":"a.example","loading":{"site":"b.example","ms":3000},"driver":"owner"}"#) == BrowserSight(phase: .shown, site: "a.example", loading: .init(site: "b.example", waited: 3)))
        #expect(sight(#"{"phase":"refused","site":"jal.co.jp","status":403}"#)?.hasPicture == true)
        #expect(sight(#"{"phase":"refused","site":"jal.co.jp","why":"lately","url":"https://www.jal.co.jp/seats"}"#) == BrowserSight(phase: .refused, site: "jal.co.jp", why: "lately", url: "https://www.jal.co.jp/seats"))
        #expect(sight(#"{"phase":"refused","site":"jal.co.jp","why":"lately"}"#)?.hasPicture == false)
        #expect(sight(#"{"phase":"needs_you","site":"a.example"}"#)?.phase == .needsYou)
        #expect(sight(#"{"phase":"unanswered","site":"a.example","ms":30000,"attempt":2}"#)?.hasPicture == false)
        #expect(sight(#"{"phase":"shown","site":"a.example","shape":"phone","himawariWaits":true}"#) == BrowserSight(phase: .shown, site: "a.example", shape: .phone, himawariWaits: true))
        #expect(sight(#"{"phase":"something-new","site":"a.example"}"#) == nil)
        #expect(sight(#""opening""#) == nil)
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
        #expect(try object(.openAgain) as NSDictionary == ["type": "again"])
        #expect(try object(.shape(OwnerScreen(width: 402.7, height: 5000, scale: 3, mobile: true), desk: true)) as NSDictionary == ["type": "shape", "desk": true, "screen": ["width": 402, "height": 4096, "scale": 3, "mobile": true] as NSDictionary])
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

    @Test func aStepThatUsedTheBrowserIsToldApartWhateverAnOlderConversationNamed() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "browser", occurredAt: at, input: #"{"action":"open","browser":"owner","url":"https://www.bilibili.com"}"#),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-2", kind: .tool, phase: .started, name: "browser", occurredAt: at, input: #"{"action":"open","url":"https://example.com"}"#),
            ExecutionRecord(id: "c", sequence: 3, itemId: "call-3", kind: .tool, phase: .started, name: "web_search", occurredAt: at, input: #"{"browser":"owner"}"#),
        ]
        #expect(ProcessStep.all(in: records).map(\.usesBrowser) == [true, true, false])
        let here = ExecutionRecord(id: "d", sequence: 4, itemId: "call-1", kind: .status, phase: .updated, name: BrowserPlace.ownComputer.recordName, occurredAt: at)
        #expect(ProcessStep.inBrowser(records + [here]).map(\.id) == ["call-1"])
        #expect(ProcessStep.inBrowser(records).isEmpty)
        #expect(ProcessStep.inBrowser([records[2]]).isEmpty)
    }

    @Test func aPageIsPutInFrontOfTheOwnerOnlyWhenHimawariOpenedItForThemToSee() {
        func shows(_ input: String, by name: String = "browser") -> Bool? {
            let record = ExecutionRecord(id: "a", sequence: 1, itemId: "call", kind: .tool, phase: .started, name: name, occurredAt: Date(timeIntervalSince1970: 1_800_000_000), input: input)
            return ProcessStep.all(in: [record]).first?.showsPage
        }
        #expect(shows(#"{"action":"open","url":"https://www.baidu.com","show":true}"#) == true)
        #expect(shows(#"{"action":"open","url":"https://www.baidu.com"}"#) == false)
        #expect(shows(#"{"action":"open","url":"https://www.baidu.com","show":false}"#) == false)
        #expect(shows(#"{"show":true}"#, by: "web_search") == false)
    }

    @Test func aHandOverCardIsToldApartFromOtherCards() throws {
        let plain = #"{"displayTitle":"发邮件","bodyPreview":null,"askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null}"#
        let handOver = #"{"displayTitle":"需要你来一下","bodyPreview":"滑块验证要你本人来","askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null,"handOver":{"browser":"owner"}}"#
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(plain.utf8)).handOver == nil)
        #expect(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(handOver.utf8)).handOver != nil)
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

    @Test func aCardThatAsksForAFilePasswordNamesTheFile() throws {
        let asking = #"{"displayTitle":"“工资单.pdf”要密码才能打开","bodyPreview":null,"askedBecause":{"kind":"rule","ruleId":null,"ruleText":null},"origin":null,"handOver":null,"passwordAsk":{"use":"file","name":"工资单.pdf"}}"#
        let asked = try JSONDecoder().decode(PendingApproval.Display.self, from: Data(asking.utf8)).passwordAsk
        #expect(asked?.use == PendingApproval.PasswordFor.file)
        #expect(asked?.name == "工资单.pdf")
    }

    @Test func openingFromACardNamesTheCardSoItsPageIsLoadedAgain() {
        let size = BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)
        func query(_ card: String?) -> [String] {
            let opening = BrowserLiveOpening(threadId: "thread", runId: "run", takeOver: true, card: card)
            return DeviceAPI.browserLiveRequest(opening, size: size).query.map { "\($0.name)=\($0.value ?? "")" }
        }
        #expect(query("apr:1") == ["card=apr:1", "maxHeight=844", "maxWidth=390", "quality=50"])
        #expect(query(nil) == ["maxHeight=844", "maxWidth=390", "quality=50"])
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

@Suite struct BrowserLiveAskTests {
    private func ask(_ json: String) throws -> BrowserLiveAsk {
        guard case let .ask(ask) = try #require(BrowserLiveEvent.decode(Data(json.utf8))) else {
            throw CocoaError(.coderInvalidValue)
        }
        return ask
    }

    private func object(_ command: BrowserLiveCommand) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: command.encoded()) as? [String: Any])
    }

    @Test func readsWhatADropDownOffersAndWhereItIs() throws {
        let menu = try ask(#"{"type":"ask","id":"a","kind":"choose","box":{"x":0.1,"y":0.2,"width":0.3,"height":0.1},"options":[{"value":"0","label":"1 人","disabled":false,"selected":true},{"value":"2","label":"3 人","group":"家庭房","disabled":true,"selected":false}]}"#)
        #expect(menu.box == BrowserLiveBox(x: 0.1, y: 0.2, width: 0.3, height: 0.1))
        #expect(menu.question == .choose([
            .init(value: "0", label: "1 人", group: nil, disabled: false, selected: true),
            .init(value: "2", label: "3 人", group: "家庭房", disabled: true, selected: false),
        ]))
        #expect(!menu.isDialog)
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"ask","id":"a","kind":"color"}"#.utf8)) == nil)
    }

    @Test func readsWhatThePageAsksAndWhichFilesItTakes() throws {
        let sure = try ask(#"{"type":"ask","id":"b","kind":"confirm","host":"hotel.example","message":"取消？","value":""}"#)
        #expect(sure.host == "hotel.example")
        #expect(sure.question == .confirm("取消？"))
        #expect(sure.isDialog)
        #expect(try ask(#"{"type":"ask","id":"c","kind":"prompt","host":"h","message":"贵姓","value":"王"}"#).question == .prompt("贵姓", typed: "王"))
        #expect(try ask(#"{"type":"ask","id":"d","kind":"file","accept":" image/*, .PDF,","multiple":true,"maxBytes":10}"#).question == .files(.init(accept: ["image/*", ".pdf"], multiple: true, maxBytes: 10)))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"asked","id":"d","failed":true}"#.utf8)) == .asked(id: "d", failed: true))
        #expect(BrowserLiveEvent.decode(Data(#"{"type":"asked","id":"d"}"#.utf8)) == .asked(id: "d", failed: false))
    }

    @Test func aDayGoesBackToThePageInThePagesOwnWordsWhateverTheTimeZone() throws {
        let day = BrowserLiveMoment(kind: .date, value: "2027-01-03", min: "2027-01-01", max: "2027-01-31")
        #expect(try day.text(#require(day.chosen)) == "2027-01-03")
        let range = try #require(day.range)
        #expect(day.text(range.lowerBound) == "2027-01-01")
        #expect(day.text(range.upperBound) == "2027-01-31")
        #expect(BrowserLiveMoment(kind: .time, value: "18:30:15", min: "", max: "").chosen.map(BrowserLiveMoment(kind: .time, value: "", min: "", max: "").text) == "18:30")
        let both = BrowserLiveMoment(kind: .dateTime, value: "2027-02-28T09:05", min: "", max: "")
        #expect(try both.text(#require(both.chosen)) == "2027-02-28T09:05")
        let month = BrowserLiveMoment(kind: .month, value: "2027-02", min: "", max: "2027-03")
        #expect(try month.text(#require(month.chosen)) == "2027-02")
        #expect(try month.text(#require(month.range).upperBound) == "2027-03")
    }

    @Test func anEmptyDayStartsAtTheOwnersTodayKeptInsideWhatThePageAllows() throws {
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let late = Date(timeIntervalSince1970: 1_798_729_200)
        let free = BrowserLiveMoment(kind: .date, value: "", min: "", max: "")
        #expect(free.range == nil)
        #expect(free.text(free.start(now: late, in: tokyo)) == "2027-01-01")
        let later = BrowserLiveMoment(kind: .date, value: "", min: "2027-03-01", max: "")
        #expect(later.text(later.start(now: late, in: tokyo)) == "2027-03-01")
        #expect(BrowserLiveMoment(kind: .time, value: "", min: "22:00", max: "06:00").range == nil)
        #expect(BrowserLiveMoment(kind: .date, value: "someday", min: "", max: "").chosen == nil)
    }

    @Test func takingOverSaysThePhoneCanAnswerAndAnswersCarryNothingWhenTheOwnerBacksOut() throws {
        #expect(try object(.control(.takeover))["asks"] as? Bool == true)
        #expect(try object(.takeOver(spot: "e3"))["asks"] as? Bool == true)
        #expect(try object(.control(.view))["asks"] == nil)
        #expect(try object(.answer(id: "a", value: "2"))["value"] as? String == "2")
        #expect(try object(.answer(id: "a", value: nil))["value"] is NSNull)
    }

    @Test func aFileTravelsInPartsThatFitOneMessageAndAddUpToTheWholeFile() throws {
        let photo = Data((0..<100_000).map { UInt8($0 % 251) })
        let parts = BrowserLiveFile(name: "photo.jpeg", data: photo).parts()
        #expect(parts.map(\.offset) == [0, 32_768, 65_536, 98_304])
        #expect(parts.reduce(Data()) { $0 + $1.data } == photo)
        for part in parts {
            let command = BrowserLiveCommand.file(id: UUID().uuidString, index: 0, name: "photo.jpeg", offset: part.offset, data: part.data)
            #expect(try command.encoded().count < 64 * 1024)
        }
        #expect(BrowserLiveFile(name: "empty.txt", data: Data()).parts().count == 1)
    }
}
