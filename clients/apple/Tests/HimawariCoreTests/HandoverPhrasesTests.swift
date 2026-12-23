import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct HandoverPhrasesTests {
    private let moment = Date(timeIntervalSince1970: 1_800_000_000)

    private func share(_ url: String, _ request: String?) -> Handover {
        Handover(entry: .share, contents: [.link(url: url, title: nil)], request: request, createdAt: moment)
    }

    private func link(_ url: String) -> [HandoverContent] {
        [.link(url: url, title: nil)]
    }

    @Test func whatYouSaidOnASiteComesBackNewestFirstAndOnlyOnThatSite() {
        let phrases = HandoverPhrases(store: MemoryLocalStore())
        phrases.remember(share("https://x.com/a/status/1", "收藏"), at: moment)
        phrases.remember(share("https://x.com/b/status/2", " 翻译一下 "), at: moment.addingTimeInterval(1))
        phrases.remember(share("https://tabelog.com/a", "帮我挑"), at: moment.addingTimeInterval(2))
        #expect(phrases.recent(for: link("https://www.X.com/c/status/3")) == ["翻译一下", "收藏"])
        #expect(phrases.recent(for: link("https://tabelog.com/b")) == ["帮我挑"])
        #expect(phrases.recent(for: link("https://example.com/")) == [])
    }

    @Test func sayingTheSameThingAgainMovesItToTheFrontInsteadOfListingItTwice() {
        let phrases = HandoverPhrases(store: MemoryLocalStore())
        phrases.remember(share("https://x.com/1", "翻译一下"), at: moment)
        phrases.remember(share("https://x.com/2", "收藏"), at: moment.addingTimeInterval(1))
        phrases.remember(share("https://x.com/3", "翻译一下"), at: moment.addingTimeInterval(2))
        #expect(phrases.recent(for: link("https://x.com/4")) == ["翻译一下", "收藏"])
    }

    @Test func nothingIsKeptWhenYouWroteNothingOrSharedSomethingWithoutASite() {
        let store = MemoryLocalStore()
        let phrases = HandoverPhrases(store: store)
        phrases.remember(share("https://x.com/1", "  "), at: moment)
        phrases.remember(Handover(entry: .share, contents: [.image(data: Data([1]), mimeType: "image/png", name: nil)], request: "这是什么", createdAt: moment), at: moment)
        phrases.remember(Handover(entry: .share, contents: [.text("记一下牛奶")], request: "记住", createdAt: moment), at: moment)
        #expect(store.names().isEmpty)
        #expect(phrases.recent(for: [.text("记一下牛奶")]) == [])
    }

    @Test func aLinkThatArrivesInsideSharedTextCountsAsItsSite() {
        let phrases = HandoverPhrases(store: MemoryLocalStore())
        phrases.remember(share("https://x.com/1", "翻译一下"), at: moment)
        #expect(phrases.recent(for: [.text("看看这条\nhttps://x.com/a/status/2")]) == ["翻译一下"])
    }

    @Test func onlyTheMostRecentPhrasesAreKeptAndSigningOutForgetsThemAll() throws {
        let phrases = HandoverPhrases(store: MemoryLocalStore())
        for index in 0...HandoverPhrases.maximumKept {
            phrases.remember(share("https://x.com/1", "第 \(index) 句"), at: moment.addingTimeInterval(TimeInterval(index)))
        }
        let kept = phrases.recent(for: link("https://x.com/1"))
        #expect(kept.count == HandoverPhrases.maximumKept)
        #expect(kept.first == "第 \(HandoverPhrases.maximumKept) 句")
        #expect(!kept.contains("第 0 句"))
        try phrases.forget()
        #expect(phrases.recent(for: link("https://x.com/1")).isEmpty)
    }

    private func desk(_ store: LocalStore, status: Int, queuesOffline: Bool = true) throws -> HandoverDesk {
        let http = DeviceHTTPClient(exchange: RecordingExchange([HTTPExchangeResponse(status: status, body: Data())]), now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return HandoverDesk(store: store, courier: HandoverCourier(api: DeviceAPI(http: http)), queuesOffline: queuesOffline, now: { Date(timeIntervalSince1970: 1_800_000_000) })
    }

    @Test func theDeskOffersAPhraseOnlyAfterTheShareWasTaken() async throws {
        let store = MemoryLocalStore()
        let refused = try desk(store, status: 503, queuesOffline: false)
        #expect(await refused.hand(share("https://x.com/1", "没送到")) == .failed(.notSent))
        #expect(refused.phrases(for: link("https://x.com/2")) == [])
        let taken = try desk(store, status: 503)
        #expect(await taken.hand(share("https://x.com/1", "翻译一下")) == .queued)
        #expect(taken.phrases(for: link("https://x.com/2")) == ["翻译一下"])
    }
}
