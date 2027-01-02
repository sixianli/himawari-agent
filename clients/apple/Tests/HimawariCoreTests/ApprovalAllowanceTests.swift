import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct ApprovalAllowanceTests {
    let challenge = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

    func approval(intent: String = #""intentId":"owner-scope:send-mail","actionKind":"COMMUNICATE","estimatedCostMicros":0,"credentialOrAccessChange":false,"deterministicFactCodes":[]"#) throws -> PendingApproval {
        let json = """
        {"approvalRequestId":"apr_1","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"high",
         "recentAuthenticationRequired":false,"requestedAt":"2026-11-13T06:38:00.000Z","expiresAt":"2026-11-13T06:48:00.000Z","decidedAt":null,
         "display":{"displayTitle":"t","askedBecause":{"kind":"no_rule_allows"}},
         "intent":{"capabilityRef":"mail","operation":"mail.send","threadId":"thr_1","runId":"run_1",\(intent)}}
        """
        return try JSONDecoder().decode(PendingApproval.self, from: Data(json.utf8))
    }

    func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    func body(_ request: URLRequest) throws -> [String: Any] {
        let data = try #require(request.httpBody)
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    var challengeReply: HTTPExchangeResponse {
        HTTPExchangeResponse(status: 201, body: Data(#"{"challenge":"\#(challenge)","expiresAt":"2026-11-13T06:40:00.000Z"}"#.utf8))
    }

    var ok: HTTPExchangeResponse { HTTPExchangeResponse(status: 200, body: Data(#"{"payload":{}}"#.utf8)) }

    @Test func aLinkOnTheCardSaysOnlyTheSiteAndStillOpensThePage() {
        let page = "https://notes.example/77aa11bb22cc4d339e4455ff66aa77bb"
        let row = PendingApproval.Card.Row(label: "在 Notes 里打开", value: page)
        #expect(row.shown == "notes.example")
        #expect(row.link?.absoluteString == page)
        #expect(PendingApproval.Card.Row(label: "标题", value: "周末采购").shown == "周末采购")
    }

    @Test func aCardWithoutATitleNeverShowsTheProgramsName() throws {
        let json = """
        {"approvalRequestId":"apr_1","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"high",
         "recentAuthenticationRequired":false,"requestedAt":"2026-11-13T06:38:00.000Z","expiresAt":"2026-11-13T06:48:00.000Z","decidedAt":null,
         "display":null,"intent":{"capabilityRef":"mail","operation":"mail.send","threadId":"thr_1","runId":"run_1"}}
        """
        let card = try JSONDecoder().decode(PendingApproval.self, from: Data(json.utf8))
        #expect(card.title == PendingApproval.untitled.localized())
        #expect(!card.title.contains("mail.send"))
    }

    @Test func aFullCardKeepsItsRowsWarningsAndFields() throws {
        let json = """
        {"displayTitle":"提交这个预约？","askedBecause":{"kind":"no_rule_allows"},
         "card":{"rows":[{"label":"时间","value":"18:30"}],"warnings":["会顺带注册成会员"],"fields":[{"label":"Phone","value":"090-0000-0000"}],"confirm":"提交","decline":"先不提交"}}
        """
        let card = try #require(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(json.utf8)).card)
        #expect(card.rows == [.init(label: "时间", value: "18:30")])
        #expect(card.warnings == ["会顺带注册成会员"])
        #expect(card.fields == [.init(label: "Phone", value: "090-0000-0000")])
        #expect(card.confirm == "提交" && card.decline == "先不提交")
        #expect(try approval().display?.card == nil)
    }

    @Test func aMacCardSaysWhetherTheMacIsThereAndOnlyOpensWebPages() throws {
        func display(_ state: String, _ url: String) throws -> PendingApproval.MacChrome {
            let json = #"{"displayTitle":"t","askedBecause":{"kind":"no_rule_allows"},"macChrome":{"state":"\#(state)","site":"jal.example","url":"\#(url)"}}"#
            return try #require(try JSONDecoder().decode(PendingApproval.Display.self, from: Data(json.utf8)).macChrome)
        }
        #expect(try display("away", "https://jal.example/a?b=1").isAway)
        #expect(try display("away", "https://jal.example/a?b=1").page?.absoluteString == "https://jal.example/a?b=1")
        #expect(try !display("connected", "https://jal.example/").isAway)
        #expect(try display("away", "javascript:alert(1)").page == nil)
        #expect(try display("away", "tel:110").page == nil)
        #expect(try approval().display?.macChrome == nil)
    }

    @Test func aCardAboutAMacAppNamesTheAppAndItsMacAndOtherCardsNameNone() throws {
        let json = #"{"displayTitle":"t","askedBecause":{"kind":"no_rule_allows"},"macApp":{"deviceId":"dev_mac","bundleId":"com.example.sheets","name":"表格"}}"#
        let display = try JSONDecoder().decode(PendingApproval.Display.self, from: Data(json.utf8))
        #expect(display.macApp == .init(deviceId: "dev_mac", bundleId: "com.example.sheets", name: "表格"))
        #expect(try approval().display?.macApp == nil)
    }

    @Test(arguments: [(ApprovalAnswer.approved, ["design/cover-2.png"]), (.approved, []), (.denied, ["design/cover-2.png"])])
    func onlyAgreeingNamesTheFilesThatStay(answer: ApprovalAnswer, kept: [String]) async throws {
        let exchange = RecordingExchange([ok])
        _ = try await api(exchange).respond(to: approval(), answer: answer, keptFiles: kept, confirm: try SoftwareKeySigner(), reason: "r")
        let payload = try #require(try body(exchange.requests[0])["payload"] as? [String: Any])
        #expect(payload["keptFiles"] as? [String] == (answer == .approved && !kept.isEmpty ? kept : nil))
    }

    @Test func openingTheSiteYourselfIsItsOwnAnswerWithNoScopeAndNoFaceSignature() async throws {
        let exchange = RecordingExchange([ok])
        let reply = try await api(exchange).respond(to: approval(), answer: .ownerOpens, allowFor: .always, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(reply == .recorded(status: "owner_opens"))
        #expect(exchange.requests.count == 1)
        let payload = try #require(try body(exchange.requests[0])["payload"] as? [String: Any])
        #expect(payload["decision"] as? String == "owner_opens")
        #expect(exchange.requests[0].value(forHTTPHeaderField: "Signature-Input")?.contains("confirm=(") != true)
    }

    @Test func anOwnerScopeActionOffersEveryChoice() throws {
        #expect(try approval().allowanceChoices(days: 7) == [.once, .thisTask, .days, .always])
        #expect(try approval().allowanceLimit == nil)
    }

    @Test func withoutTheOwnersDayCountTheDaysChoiceIsLeftOut() throws {
        #expect(try approval().allowanceChoices(days: nil) == [.once, .thisTask, .always])
    }

    @Test func theDayCountComesFromTheRuleBook() async throws {
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(#"{"payload":{"rules":[],"allowances":[],"allowanceDays":30}}"#.utf8))])
        #expect(try await api(exchange).allowanceDays() == 30)
        #expect(try body(exchange.requests[0])["type"] as? String == "memory.rules.read")
    }

    @Test func spendingCredentialsPresenceAndOtherActionsOnlyAllowOnce() throws {
        let cases: [(String, ApprovalAllowanceLimit)] = [
            (#""intentId":"owner-scope:a","estimatedCostMicros":800000"#, .spending),
            (#""intentId":"owner-scope:a","actionKind":"PURCHASE_OR_FUNDS""#, .spending),
            (#""intentId":"owner-scope:a","credentialOrAccessChange":true"#, .credential),
            (#""intentId":"owner-scope:a","deterministicFactCodes":["owner_presence_required"]"#, .ownerPresence),
            (#""intentId":"code:write-file""#, .asksEveryTime),
            (#""actionKind":"COMMUNICATE""#, .asksEveryTime),
        ]
        for (intent, limit) in cases {
            let found = try approval(intent: intent)
            #expect(found.allowanceLimit == limit)
            #expect(found.allowanceChoices(days: 7) == [.once])
        }
    }

    func payment() throws -> PendingApproval {
        let json = """
        {"approvalRequestId":"apr_pay","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"critical",
         "recentAuthenticationRequired":true,"requestedAt":"2026-12-23T06:38:00.000Z","expiresAt":"2026-12-24T06:38:00.000Z","decidedAt":null,
         "display":{"displayTitle":"付给 豆の店 ¥3,480？","askedBecause":{"kind":"no_rule_allows"},
                    "purchase":{"site":"mame.example","page":"https://mame.example/checkout/confirm","shop":"豆の店",
                                "items":[{"what":"中焙咖啡豆 200 g，2 包","quote":"中煎り 200g × 2"}],"total":"¥3,480","paidWith":"Visa 末尾 4242"}},
         "intent":{"capabilityRef":"browser","operation":"pay","threadId":"thr_1","runId":"run_1","actionKind":"PURCHASE_OR_FUNDS"}}
        """
        return try JSONDecoder().decode(PendingApproval.self, from: Data(json.utf8))
    }

    @Test func payingSignsTheShopTheItemsAndTheTotalShownOnTheCard() async throws {
        let exchange = RecordingExchange([challengeReply, ok])
        let reply = try await api(exchange).respond(to: payment(), answer: .approved, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(reply == .recorded(status: "approved"))
        let request = try #require(exchange.requests.last)
        #expect(request.value(forHTTPHeaderField: "Signature-Input")?.contains("confirm=(") == true)
        #expect(request.value(forHTTPHeaderField: "Content-Digest") != nil)
        let sent = try #require(try body(request)["payload"] as? [String: Any])
        let purchase = try #require(sent["purchase"] as? [String: Any])
        #expect(purchase["site"] as? String == "mame.example")
        #expect(purchase["page"] as? String == "https://mame.example/checkout/confirm")
        #expect(purchase["shop"] as? String == "豆の店")
        #expect(purchase["total"] as? String == "¥3,480")
        #expect(purchase["paidWith"] as? String == "Visa 末尾 4242")
        #expect(purchase["items"] as? [[String: String]] == [["what": "中焙咖啡豆 200 g，2 包", "quote": "中煎り 200g × 2"]])
    }

    @Test func aPaymentCanOnlyBeAllowedOnce() throws {
        #expect(try payment().allowanceChoices(days: 7) == [.once])
    }

    @Test func anythingElseSendsNoPurchase() async throws {
        let exchange = RecordingExchange([ok])
        _ = try await api(exchange).respond(to: approval(), answer: .approved, confirm: try SoftwareKeySigner(), reason: "r")
        let sent = try #require(try body(exchange.requests[0])["payload"] as? [String: Any])
        #expect(sent["purchase"] == nil)
    }

    @Test func approvingForTheOwnersDaysRecordsTheScopeAfterTheApproval() async throws {
        let exchange = RecordingExchange([challengeReply, ok, challengeReply, ok])
        let reply = try await api(exchange).respond(to: approval(), answer: .approved, allowFor: .days, days: 14, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(reply == .recorded(status: "approved"))
        let gateway = exchange.requests.filter { $0.url?.path == "/api/device/v1/gateway" }
        #expect(try gateway.map { try body($0)["type"] as? String } == ["approval.respond", "approval.allowance.set"])
        let sent = try body(gateway[1])
        #expect(sent["risk"] as? String == "medium")
        let payload = try #require(sent["payload"] as? [String: Any])
        #expect(payload["approvalRequestId"] as? String == "apr_1")
        #expect(payload["allowFor"] as? String == "days")
        #expect(payload["days"] as? Int == 14)
    }

    @Test func pickingDaysWithoutAKnownCountSendsNoScope() async throws {
        let exchange = RecordingExchange([ok])
        let reply = try await api(exchange).respond(to: approval(), answer: .approved, allowFor: .days, days: nil, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(reply == .recorded(status: "approved"))
        #expect(exchange.requests.count == 1)
    }

    @Test func allowingForThisTaskSendsNullDays() async throws {
        let exchange = RecordingExchange([challengeReply, ok, challengeReply, ok])
        _ = try await api(exchange).respond(to: approval(), answer: .approved, allowFor: .thisTask, confirm: try SoftwareKeySigner(), reason: "r")
        let payload = try #require(try body(exchange.requests[3])["payload"] as? [String: Any])
        #expect(payload["allowFor"] as? String == "this_task")
        #expect(payload["days"] is NSNull)
    }

    @Test func onlyThisTimeSendsNoScope() async throws {
        let exchange = RecordingExchange([ok])
        let reply = try await api(exchange).respond(to: approval(), answer: .approved, allowFor: .once, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(reply == .recorded(status: "approved"))
        #expect(exchange.requests.count == 1)
        #expect(exchange.requests[0].value(forHTTPHeaderField: "Signature-Input")?.contains("confirm=(") != true)
    }

    @Test func decliningOrAnOnceOnlyCardSendsNoScopeWhateverWasPicked() async throws {
        let declined = RecordingExchange([ok])
        _ = try await api(declined).respond(to: approval(), answer: .denied, allowFor: .always, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(declined.requests.count == 1)
        let spending = RecordingExchange([ok])
        _ = try await api(spending).respond(to: approval(intent: #""intentId":"owner-scope:a","estimatedCostMicros":1"#), answer: .approved, allowFor: .always, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(spending.requests.count == 1)
    }

    @Test func aFailedScopeStillCountsTheApproval() async throws {
        let exchange = RecordingExchange([challengeReply, ok, challengeReply, HTTPExchangeResponse(status: 400, body: Data(#"{"error":{"code":"ALLOWANCE_ACTION_ASKS_EVERY_TIME"}}"#.utf8))])
        let reply = try await api(exchange).respond(to: approval(), answer: .approved, allowFor: .always, confirm: try SoftwareKeySigner(), reason: "r")
        #expect(reply == .allowanceNotSaved)
    }

    @Test func anApprovalFromASubthreadNamesItsTaskAndSubthreadAndAnOlderServerStillDecodes() throws {
        let decoder = JSONDecoder()
        let named = try decoder.decode(PendingApproval.Origin.self, from: Data(#"{"threadId":"main","threadTitle":"和她的对话","task":"找牙医","subthread":"查价格"}"#.utf8))
        #expect(named.task == "找牙医")
        #expect(named.subthread == "查价格")
        let older = try decoder.decode(PendingApproval.Origin.self, from: Data(#"{"threadId":"main","threadTitle":"和她的对话"}"#.utf8))
        #expect(older.task == nil)
        #expect(older.subthread == nil)
    }
}
