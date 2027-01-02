import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor AppServer: DeviceTransport {
    private let outcome: String
    private let started: String
    private let sends: Bool
    private var connected: Bool
    private(set) var signIns: [String] = []

    init(outcome: String = "connected", connected: Bool = false, sends: Bool = true, started: String = #"{"kind":"browser","authorizationUrl":"https://notion.example/oauth"}"#) {
        self.outcome = outcome
        self.connected = connected
        self.sends = sends
        self.started = started
    }

    func connectElsewhere() { connected = true }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        await answer(path, (try? JSONDecoder().decode([String: JSONValue].self, from: json)) ?? [:])
    }

    private func answer(_ path: String, _ body: [String: JSONValue]) -> DeviceResponse {
        switch path {
        case ConnectionAuthorization.startPath:
            if case .string(let connection) = body["connection"] { signIns.append(connection) }
            return reply(started)
        case ConnectionAuthorization.completePath:
            connected = connected || outcome == "connected"
            return reply(#"{"outcome":"\#(outcome)"}"#)
        case ConnectionsStore.listPath:
            let status = connected ? "connected" : "disconnected"
            return reply("""
            {"connections":[
              {"name":"gmail","title":"Gmail","status":"\(status)","access":\(connected ? sends ? #"["read","send"]"# : #"["read"]"# : "[]")},
              {"name":"notion","title":"Notion","status":"\(status)","access":["read"]}]}
            """)
        default:
            return DeviceResponse(status: 404, body: Data("{}".utf8))
        }
    }

    private func reply(_ json: String) -> DeviceResponse { DeviceResponse(status: 200, body: Data(json.utf8)) }
}

@MainActor
private final class Said {
    var answers: [String: String] = [:]
}

@MainActor
final class AccessSignInTests: XCTestCase {
    private let scheme = "win.siyi.himawari.app"

    private func card(_ id: String, _ access: String, run: String, at: String = "2027-01-02T01:02:00.000Z") throws -> PendingApproval {
        try JSONDecoder().decode(PendingApproval.self, from: Data("""
        {"approvalRequestId":"\(id)","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"low",
         "recentAuthenticationRequired":false,"requestedAt":"\(at)","expiresAt":"2999-11-13T06:48:00.000Z","decidedAt":null,
         "display":{"displayTitle":"要先连接 Notion","askedBecause":{"kind":"no_rule_allows"},"accessAsk":{"access":"\(access)","deviceId":null,"deviceName":""}},
         "intent":{"capabilityRef":"app.action","operation":"run","threadId":"thr_1","runId":"\(run)"}}
        """.utf8))
    }

    private func asked(_ server: AppServer, _ cards: [PendingApproval]) -> (DeviceActionsModel, Said) {
        let said = Said()
        let gateway = ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" })
        let signIns = AccessSignIns(connections: ConnectionsStore(gateway: gateway, callbackScheme: scheme), gmail: GmailStore(gateway: gateway, callbackScheme: scheme))
        let model = DeviceActionsModel(
            pending: cards, handled: [], abilityStore: AbilitiesStore(gateway: gateway) { nil }, permissions: [],
            send: { approval, answer, _, _, _ in
                said.answers[approval.id] = answer.rawValue
                return .recorded(status: answer.rawValue)
            },
            access: AccessAsks(store: nil, signIns: signIns) { "dev_phone" }
        )
        return (model, said)
    }

    private func returning(_ host: String = ConnectionsStore.callbackHost) -> AccessSignIns.SignIn {
        { _, scheme in URL(string: "\(scheme)://\(host)?state=s") }
    }

    func testSigningInAnswersTheCardOnlyOnceTheAppIsReallyConnectedAndLeavesOneLine() async throws {
        let server = AppServer()
        let notion = try card("apr_1", "app:notion", run: "run_1")
        let (model, said) = asked(server, [notion])
        XCTAssertEqual(model.accessPlace(notion), .signIn)
        XCTAssertNil(model.accessNote(notion))
        let client = await model.signIn(for: notion, using: returning())
        XCTAssertNil(client)
        let signIns = await server.signIns
        XCTAssertEqual(signIns, ["notion"])
        XCTAssertEqual(said.answers, ["apr_1": "approved"])
        XCTAssertEqual(model.access.lines(in: "run_1").map(\.outcome), [.connected])
    }

    func testClosingTheSignInPageLeavesTheCardAndRefusingThereEndsIt() async throws {
        let notion = try card("apr_1", "app:notion", run: "run_1")
        let (closed, unsaid) = asked(AppServer(), [notion])
        _ = await closed.signIn(for: notion) { _, _ in nil }
        XCTAssertEqual(unsaid.answers, [:])
        XCTAssertEqual(closed.pending.count, 1)
        XCTAssertNil(closed.notices["apr_1"])
        let (refused, said) = asked(AppServer(outcome: "denied"), [notion])
        _ = await refused.signIn(for: notion, using: returning())
        XCTAssertEqual(said.answers, ["apr_1": "denied"])
        XCTAssertEqual(refused.access.lines(in: "run_1").map(\.outcome), [.notConnected])
    }

    func testAFailedSignInSaysWhyOnTheCardAndKeepsIt() async throws {
        let notion = try card("apr_1", "app:notion", run: "run_1")
        let (model, said) = asked(AppServer(outcome: "exchange_failed"), [notion])
        _ = await model.signIn(for: notion, using: returning())
        XCTAssertEqual(said.answers, [:])
        XCTAssertEqual(model.pending.count, 1)
        XCTAssertNotNil(model.notices["apr_1"])
        XCTAssertTrue(model.access.asking.isEmpty, "the button stays dead after a failure")
    }

    func testSendingMailIsNotGivenUntilGoogleAllowedSending() async throws {
        let sending = try card("apr_1", "mail:gmail.send", run: "run_1")
        let (model, said) = asked(AppServer(connected: true, sends: false), [sending])
        await model.settleConnectedElsewhere()
        XCTAssertEqual(said.answers, [:], "reading alone was taken for permission to send")
        _ = await model.signIn(for: sending, using: returning(GmailStore.callbackHost))
        XCTAssertEqual(said.answers, [:])
        XCTAssertNotNil(model.notices["apr_1"])
        let (granted, yes) = asked(AppServer(), [sending])
        _ = await granted.signIn(for: sending, using: returning(GmailStore.callbackHost))
        XCTAssertEqual(yes.answers, ["apr_1": "approved"])
    }

    func testTwoWaitingCardsForOneAppShowOnceAndAreAnsweredTogether() async throws {
        let first = try card("apr_1", "app:notion", run: "run_1")
        let second = try card("apr_2", "app:notion", run: "run_2", at: "2027-01-02T01:05:00.000Z")
        let mail = try card("apr_3", "mail:gmail", run: "run_3")
        let (model, said) = asked(AppServer(), [first, second, mail])
        XCTAssertEqual(model.cards.map(\.id), ["apr_2", "apr_3"])
        _ = await model.signIn(for: second, using: returning())
        XCTAssertEqual(said.answers, ["apr_1": "approved", "apr_2": "approved"])
        let (dropped, no) = asked(AppServer(), [first, second, mail])
        await dropped.drop(second)
        XCTAssertEqual(no.answers, ["apr_1": "denied", "apr_2": "denied"])
    }

    func testConnectingItOnThePageForAppsAnswersTheCardToo() async throws {
        let server = AppServer()
        let notion = try card("apr_1", "app:notion", run: "run_1")
        let (model, said) = asked(server, [notion])
        await model.settleConnectedElsewhere()
        XCTAssertEqual(said.answers, [:], "an app that is not connected was taken for connected")
        await server.connectElsewhere()
        await model.settleConnectedElsewhere()
        XCTAssertEqual(said.answers, ["apr_1": "approved"])
    }

    func testAnAppThatWantsItsOwnClientOpensThatPageInstead() async throws {
        let notion = try card("apr_1", "app:notion", run: "run_1")
        let server = AppServer(started: #"{"kind":"client_required","redirectUri":"https://h.example/cb","serverUrl":"https://notion.example/mcp","setupUrl":"https://notion.example/apps"}"#)
        let (model, said) = asked(server, [notion])
        let client = await model.signIn(for: notion, using: returning())
        XCTAssertEqual(client?.name, "notion")
        XCTAssertEqual(client?.setup.serverUrl, "https://notion.example/mcp")
        XCTAssertEqual(said.answers, [:])
    }

    func testAPermissionOfADeviceIsNeverTakenForAnApp() {
        XCTAssertNil(ConnectTarget(access: "calendar"))
        XCTAssertNil(ConnectTarget(access: "ability:calendar.read"))
        XCTAssertEqual(ConnectTarget(access: "app:notion"), .app("notion"))
    }
}
