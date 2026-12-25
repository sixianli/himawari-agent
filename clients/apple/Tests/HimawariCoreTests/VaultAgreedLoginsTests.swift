import Foundation
import Testing
@testable import HimawariCore

@Suite struct VaultAgreedLoginsTests {
    let now = Date(timeIntervalSince1970: 1_798_000_000)
    let address = "k3v9q2@siyi.win"

    func card(name: String = "shop.example.com", newLogin: Bool = true) throws -> PendingApproval {
        let login = newLogin ? #""newLogin":{"name":"\#(name)","username":"\#(address)"}"# : #""newLogin":null"#
        let json = """
        {"approvalRequestId":"apr_1","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"medium",
         "recentAuthenticationRequired":false,"requestedAt":"2026-12-23T06:38:00.000Z","expiresAt":"2026-12-23T06:48:00.000Z","decidedAt":null,
         "display":{"displayTitle":"注册","askedBecause":{"kind":"no_rule_allows"},
                    "card":{"rows":[{"label":"条款","value":"https://shop.example.com/terms"}],"warnings":[],"fields":[],"confirm":"注册","decline":"先不注册",\(login)}},
         "intent":{"capabilityRef":"owner.browser.public","operation":"sign_up","threadId":"thr_1","runId":"run_1"}}
        """
        return try JSONDecoder().decode(PendingApproval.self, from: Data(json.utf8))
    }

    func request(origin: String = "https://shop.example.com", name: String = "shop.example.com", username: String? = nil, makesNew: Bool = true) -> VaultPendingRequest {
        VaultPendingRequest(id: "vr_1", nonce: "n", itemIds: ["vi_1"], itemVersions: [1], origin: origin, pageVersion: "page-1", ephemeralPublicKey: "", expiresAt: "2026-12-23T06:42:00.000Z", createdAt: "2026-12-23T06:40:00.000Z", purpose: "注册", newLogin: makesNew ? VaultNewLogin(name: name, username: username ?? address, maximumLength: nil) : nil)
    }

    @Test func theLoginTheOwnerJustAgreedToOnTheCardIsAnsweredOnce() throws {
        var agreed = VaultAgreedLogins()
        agreed.add(try card(), now: now)
        #expect(agreed.waits(now: now))
        let first = agreed.take([request(makesNew: false), request()], now: now.addingTimeInterval(5))
        #expect(first == request())
        let second = agreed.take([request()], now: now.addingTimeInterval(6))
        #expect(second == nil)
        #expect(!agreed.waits(now: now.addingTimeInterval(6)))
    }

    @Test func anyOtherSiteAddressOrKeptLoginStillShowsTheSheet() throws {
        var agreed = VaultAgreedLogins()
        agreed.add(try card(), now: now)
        let others = [
            request(origin: "https://evil.example.net"),
            request(origin: "https://shop.example.com.evil.example.net"),
            request(origin: "https://other.example.com", name: "other.example.com"),
            request(username: "someone-else@siyi.win"),
            request(makesNew: false),
        ]
        let taken = agreed.take(others, now: now)
        #expect(taken == nil)
        #expect(agreed.waits(now: now))
    }

    @Test func anAgreementRunsOutAndAnOrdinaryCardLeavesNone() throws {
        var agreed = VaultAgreedLogins()
        agreed.add(try card(newLogin: false), now: now)
        #expect(!agreed.waits(now: now))
        #expect(agreed.added == 0)
        agreed.add(try card(), now: now)
        let late = agreed.take([request()], now: now.addingTimeInterval(3 * 60))
        #expect(late == nil)
    }

    @Test(arguments: [
        ("https://shop.example.com/terms", true),
        ("http://shop.example.com/terms", false),
        ("javascript:alert(1)", false),
        ("https://", false),
        ("k3v9q2@siyi.win", false),
    ])
    func onlyAFullHttpsAddressOnTheCardOpens(value: String, opens: Bool) {
        #expect((PendingApproval.Card.Row(label: "条款", value: value).link != nil) == opens)
    }
}
