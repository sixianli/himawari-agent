import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing

private struct Frame: ScreenFrame {
    let takenAt: TimeInterval = 0
    let shades = [UInt8](repeating: 90, count: 98 * 200).withUnsafeBufferPointer {
        ScreenShades(luma: $0, width: 98, height: 200, bytesPerRow: 98)!
    }
}

private struct Screen: LivePicture {
    let takenAt = Date(timeIntervalSince1970: 0)
    let width = 400
    let height = 800
    let scale = 1.0
    let up = PictureSide.up
    let glimpse = PictureGlimpse(shades: [UInt8](repeating: 0, count: PictureGlimpse.side * PictureGlimpse.side))!
    let words: [PictureLine]

    func readWords() async throws -> [PictureLine] { words }
    func jpeg(covering areas: [PictureArea]) throws -> Data { Data("covered \(areas.count)".utf8) }
}

private struct OneAnswer: HTTPExchange {
    let status: Int
    let body: String

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: status, body: Data(body.utf8))
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }
}

private actor Server: PhoneErrandServer {
    struct Broken: Error {}

    private let covered: [PictureArea]?
    private(set) var pictures: [Data] = []
    private(set) var words: [PictureLine] = []

    init(covered: [PictureArea]?) {
        self.covered = covered
    }

    func secrets(in lines: [PictureLine], width: Int, height: Int) async throws -> [PictureArea] {
        guard let covered else { throw Broken() }
        return covered
    }

    func phoneErrandStep(_ actionId: String, picture: Data, width: Int, height: Int, words: [PictureLine], done: [PhoneStepDone], routes: [PhoneRoute]) async throws -> PhoneDecision {
        pictures.append(picture)
        self.words = words
        return .answer("好", last: nil)
    }

    func keepPhoneErrandNumbers(_ actionId: String, _ numbers: PhoneErrandNumbers) async throws {}
}

@Suite struct PhoneErrandServerTests {
    private static let secret = PictureLine(text: "验证码 482913", x: 20, y: 100, width: 200, height: 20)
    private static let plain = PictureLine(text: "通用", x: 20, y: 300, width: 80, height: 20)

    private static func answer(_ status: Int, _ body: String) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: OneAnswer(status: status, body: body))
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    @Test func theReasonTheBoardWasGoneIsToldApartAndKept() throws {
        let pairing = PhoneHandTrouble(NSError(domain: "CBATTErrorDomain", code: 15), otherwise: .noCommands)
        #expect(pairing.problem == .notPaired)
        #expect(pairing.fault == "CBATTErrorDomain 15")
        #expect(PhoneHandTrouble(NSError(domain: "CBErrorDomain", code: 14), otherwise: .dropped).problem == .notPaired)
        #expect(PhoneHandTrouble(NSError(domain: "CBErrorDomain", code: 6), otherwise: .dropped).problem == .dropped)
        #expect(PhoneHandTrouble(nil, otherwise: .noCommands) == PhoneHandTrouble(.noCommands))
        let kept = PhoneErrandNumbers(PhoneLookUpReport(ended: .boardGone), appVersion: "1", boardVersion: nil, trouble: pairing)
        let sent = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(kept)) as? [String: Any])
        #expect(sent["why"] as? String == "notPaired")
        #expect(sent["fault"] as? String == "CBATTErrorDomain 15")
        let fine = PhoneErrandNumbers(PhoneLookUpReport(ended: .finished), appVersion: "1", boardVersion: "finger-2")
        let without = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(fine)) as? [String: Any])
        #expect(without["why"] == nil)
        #expect(without["fault"] == nil)
        #expect(without["card"] == nil)
        let start = try #require(without["start"] as? [String: Any])
        #expect(Set(start.keys) == ["touches", "offBy", "homes", "left", "turns", "pictures", "mostChanged"])
        #expect(start["offBy"] is NSNull)
        #expect(start["left"] as? Bool == false)
        let screen = try #require(without["screen"] as? [String: Int])
        #expect(screen == ["rounds": 1, "slowestArrivalMs": 0, "stillNotices": 0, "unseenTouches": 0])
    }

    @Test func theNumbersSayWhetherTheCardOpenedAndWhyNot() throws {
        func card(_ news: PhoneErrandCardNews) throws -> String? {
            let kept = PhoneErrandNumbers(PhoneLookUpReport(ended: .finished), appVersion: "1", boardVersion: nil, card: news)
            return try (JSONSerialization.jsonObject(with: JSONEncoder().encode(kept)) as? [String: Any])?["card"] as? String
        }
        #expect(try card(.shown) == "shown")
        #expect(try card(.turnedOff) == "off")
        #expect(try card(.takenAway) == "taken away")
        #expect(try card(.failed("targetMaximumExceeded")) == "failed targetMaximumExceeded")
        #expect(try card(.failed("错误：" + String(repeating: "a", count: 90))) == "failed " + String(repeating: "a", count: 40))
    }

    @Test func theCardSaysTheResultOrWhyItStopped() {
        func said(_ result: PhoneLookUpReport.Result) -> PhoneErrandLiveState {
            PhoneErrandLiveState(over: result) { "because \($0.rawValue)" }
        }
        #expect(said(.answer("乙店\n4.3 元")) == PhoneErrandLiveState(.done, "乙店 4.3 元"))
        #expect(said(.stuck(why: "sign_in", words: "要登录")) == PhoneErrandLiveState(.stopped, "要登录"))
        #expect(said(.ended(.phoneCall)) == PhoneErrandLiveState(.stopped, "because phoneCall"))
        #expect(said(.answer(String(repeating: "长", count: 200))).line.count == PhoneErrandLiveState.longestLine)
    }

    @Test func theCardCountsEachStepItAnnouncesOnce() {
        let waking = PhoneErrandLiveState(.working, "正在叫醒")
        #expect(waking.step == nil)
        let opening = waking.moved(to: "正在打开", watching: true)
        #expect(opening == PhoneErrandLiveState(.watching, "正在打开", step: 1))
        #expect(opening.moved(to: "正在打开", watching: true).step == 1)
        let looking = opening.moved(to: "正在找美式", watching: true)
        #expect(looking.step == 2)
        #expect(looking.moved(to: "重新共享", watching: false) == PhoneErrandLiveState(.working, "重新共享", step: 2))
    }

    @Test func aStepLongerThanTheCardIsStillTheSameStep() {
        let long = String(repeating: "长", count: 200)
        let first = PhoneErrandLiveState(.working, "").moved(to: long, watching: true)
        #expect(first.moved(to: long, watching: true).step == 1)
    }

    @Test func aCardFromBeforeStepsWereCountedStillReads() throws {
        let old = Data(#"{"phase":"watching","line":"正在找"}"#.utf8)
        #expect(try JSONDecoder().decode(PhoneErrandLiveState.self, from: old) == PhoneErrandLiveState(.watching, "正在找"))
    }

    @Test func coveredWordsNeverTravelWithThePicture() async throws {
        let server = Server(covered: [PictureArea(x: 90, y: 98, width: 130, height: 24)])
        let eyes = PhoneErrandEyes(actionId: "a", server: server) { _ in Screen(words: [Self.secret, Self.plain]) }
        let look = try await eyes.next(on: Frame(), done: []) { _ in [] }
        #expect(look.decision == .answer("好", last: nil))
        #expect(look.words.map(\.text) == [Self.plain.text])
        #expect(await server.pictures == [Data("covered 1".utf8)])
        #expect(await server.words == [Self.plain])
    }

    @Test func whenNobodyCanSayWhatToCoverThePictureStaysOnThePhone() async throws {
        let server = Server(covered: nil)
        let eyes = PhoneErrandEyes(actionId: "a", server: server) { _ in Screen(words: [Self.secret]) }
        await #expect(throws: PhoneEyesFailure.mayHoldSecrets) { try await eyes.next(on: Frame(), done: []) { _ in [] } }
        #expect(await server.pictures.isEmpty)
        let blind = PhoneErrandEyes(actionId: "a", server: server) { _ in nil }
        await #expect(throws: PhoneEyesFailure.mayHoldSecrets) { try await blind.next(on: Frame(), done: []) { _ in [] } }
    }

    @Test func theServersStepsBecomeOrdersForTheHand() async throws {
        let long = String(repeating: "长", count: 100)
        let api = try Self.answer(200, """
        {"kind":"steps","last":"worked","risky":[[0.1,0.2,0.3,0.4]],"note":"打开","steps":[
        {"do":"tap","at":[0.5,0.25]},{"do":"hold","at":[0.5,0.5],"seconds":1.5},
        {"do":"swipe","from":[0.5,0.72],"to":[0.5,0.3]},{"do":"type","text":"\(long)"},{"do":"enter"},{"do":"home"}]}
        """)
        let decision = try await api.phoneErrandStep("a", picture: Data(), width: 1, height: 1, words: [], done: [], routes: [])
        let parts = String(repeating: "长", count: 53)
        #expect(decision == .steps([
            .tap(ScreenSpot(x: 0.5, y: 0.25)), .hold(ScreenSpot(x: 0.5, y: 0.5), seconds: 1.5),
            .swipe(from: ScreenSpot(x: 0.5, y: 0.72), to: ScreenSpot(x: 0.5, y: 0.3), seconds: 0.3),
            .type(parts), .type(String(repeating: "长", count: 47)), .enter, .home,
        ], risky: [ScreenBox(left: 0.1, top: 0.2, right: 0.3, bottom: 0.4)], note: "打开", last: .worked))
        let fixed = try Self.answer(200, #"{"kind":"steps","last":"none","weight":"same_every_time","risky":[],"note":"n","steps":[{"do":"enter"}]}"#)
        #expect(try await fixed.phoneErrandStep("a", picture: Data(), width: 1, height: 1, words: [], done: [], routes: []) == .steps([.enter], risky: [], note: "n", last: nil, weight: .sameEveryTime))
    }

    @Test func aRouteIsFollowedOnlyWhenThisPhoneOfferedIt() async throws {
        let shades = try #require(Self.shades())
        let face = ScreenFace(width: 393, height: 852, untouchableTop: 59, untouchableBottom: 34)
        let routes = PhoneRoutes(PhoneRouteBook(salt: 1), app: "示例外卖", face: face) { _ in }
        let button = ScreenWord(text: "点单", box: ScreenBox(left: 0.4, top: 0.4, right: 0.6, bottom: 0.45))
        let steps = try #require(await routes.steps([.tap(ScreenSpot(x: 0.5, y: 0.425)), .type("茶"), .enter], before: [shades, shades, shades], words: [button]))
        let route = PhoneRoute(steps: steps, usedAt: .now)
        func asked(_ said: String) async throws -> PhoneDecision {
            try await Self.answer(200, said).phoneErrandStep("a", picture: Data(), width: 1, height: 1, words: [], done: [], routes: [route])
        }
        let follow = try await asked(#"{"kind":"follow","last":"worked","route":0,"count":3,"typed":["咖啡"],"note":"照上次的路搜"}"#)
        #expect(follow == .follow(route, steps: 3, typed: ["咖啡"], note: "照上次的路搜", last: .worked))
        for (number, count) in [(1, 1), (-1, 1), (0, 0), (0, 4)] {
            await #expect(throws: DeviceAPIError.invalidResponse) {
                try await asked(#"{"kind":"follow","last":"worked","route":\#(number),"count":\#(count),"typed":[],"note":"n"}"#)
            }
        }
    }

    private static func shades() -> ScreenShades? {
        [UInt8](repeating: 200, count: 393 * 852).withUnsafeBufferPointer { ScreenShades(luma: $0, width: 393, height: 852, bytesPerRow: 393) }
    }

    @Test func aStepTheAppDoesNotKnowIsNeverGuessed() async throws {
        let api = try Self.answer(200, #"{"kind":"steps","last":"none","risky":[],"note":"n","steps":[{"do":"pay","at":[0.5,0.5]}]}"#)
        await #expect(throws: DeviceAPIError.invalidResponse) {
            try await api.phoneErrandStep("a", picture: Data(), width: 1, height: 1, words: [], done: [], routes: [])
        }
    }

    @Test func aRefusalSaysWhetherTheErrandIsOver() async throws {
        await #expect(throws: PhoneEyesFailure.notUnderWay) {
            try await Self.answer(409, #"{"code":"PHONE_ERRAND_NOT_UNDER_WAY"}"#).phoneErrandStep("a", picture: Data(), width: 1, height: 1, words: [], done: [], routes: [])
        }
        await #expect(throws: PhoneEyesFailure.unanswered) {
            try await Self.answer(503, #"{"code":"PHONE_ERRAND_NO_ANSWER"}"#).phoneErrandStep("a", picture: Data(), width: 1, height: 1, words: [], done: [], routes: [])
        }
    }

    @Test func anErrandNeverOutlivesTheTimeTheServerWaits() throws {
        let now = Date(timeIntervalSince1970: 1_000_000)
        func task(_ minutes: Double, expiresIn: TimeInterval) throws -> PhoneErrandTask {
            try PhoneErrandTask(phoneDelivery(minutes: minutes, expires: now.addingTimeInterval(expiresIn)))
        }
        #expect(try task(1, expiresIn: 900).seconds(from: now) == 180)
        #expect(try task(5, expiresIn: 3600).seconds(from: now) == 600)
        #expect(try task(5, expiresIn: 400).seconds(from: now) == 340)
    }

    @Test func stoppingAtThePaymentPageSaysItIsYourTurnAndAnythingElseDoesNot() {
        func state(_ why: String) -> PhoneErrandLiveState {
            PhoneErrandLiveState(over: .stuck(why: why, words: "乙店冰美式 4.3 元"), because: { _ in "" })
        }
        #expect(state("ready_to_pay") == PhoneErrandLiveState(.yours, "乙店冰美式 4.3 元"))
        #expect(!state("ready_to_pay").phase.canStop)
        for why in ["might_commit", "needs_owner", "would_change", "cannot"] { #expect(state(why).phase == .stopped) }
    }

    @Test func theSunflowerWaitsForYouOnlyWhileThePhoneIsLeftAtThePaymentPage() {
        let left = Date(timeIntervalSince1970: 1_000_000)
        func step(_ motion: String, _ ended: Date) -> ProcessStep {
            ProcessStep(id: motion, title: "", icon: .deviceMobile, phase: .completed, startedAt: ended, endedAt: ended, motion: motion)
        }
        let paid = [step("mobile.wait", left), step("bubble.tell", left.addingTimeInterval(5))]
        #expect(paid.phoneLeftForYouAt == left)
        #expect([step("mobile.tap", left)].phoneLeftForYouAt == nil)
        #expect(left.addingTimeInterval(599).isWhilePhoneWaits(since: left))
        #expect(!left.addingTimeInterval(600).isWhilePhoneWaits(since: left) && !left.isWhilePhoneWaits(since: nil))
    }

    @Test func aKeptScreenIsGivenUpADayAfterItWasLastUsed() {
        let start = Date(timeIntervalSince1970: 1_000_000)
        var kept = ScreenSharing(began: start)
        #expect(kept.endsUnusedAt == start.addingTimeInterval(86400))
        kept.used(at: start.addingTimeInterval(3600))
        #expect(kept.endsUnusedAt == start.addingTimeInterval(90000))
        #expect(kept.ended(at: start.addingTimeInterval(7200), why: "com.apple.Stream:Error -3821 “x”") == EndedScreenSharing(minutes: 120, errands: 1, why: "com.apple.StreamError -3821 x"))
    }

    @MainActor @Test func sharingStaysOnUnlessYouSaidToEndItEachTime() {
        let store = MemoryLocalStore()
        let choice = PhoneSharingChoice(store: store)
        var told = 0
        choice.turnedOff = { told += 1 }
        #expect(choice.staysOn && choice.ended == nil)
        choice.ended = EndedScreenSharing(minutes: 5, errands: 2, why: "unused")
        choice.staysOn = false
        #expect(told == 1)
        let later = PhoneSharingChoice(store: store)
        #expect(!later.staysOn && later.ended?.why == "unused")
        later.ended = nil
        later.staysOn = true
        let last = PhoneSharingChoice(store: store)
        #expect(last.staysOn && last.ended == nil && told == 1)
    }
}

func phoneDelivery(id: String = "dact_00000000000000000000000000000077", mode: DeviceActionMode = .perform, minutes: Double = 1, expires: Date) -> DeviceActionDelivery {
    DeviceActionDelivery(
        id: id,
        mode: mode,
        action: "phone_apps.look_up",
        schemaVersion: 1,
        arguments: ["app": .string("练习 App"), "goal": .string("看页码"), "minutes": .number(minutes)],
        ownerPresence: false,
        readBack: .none,
        snapshotBefore: false,
        reversible: true,
        risk: "LOW",
        expiresAt: DeviceActionTime.stamp(expires),
        detail: [:]
    )
}
