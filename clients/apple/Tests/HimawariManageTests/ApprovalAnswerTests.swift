import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private final class ApprovalServer: HTTPExchange, @unchecked Sendable {
    enum Answer { case recorded, changed, offline, refused(Int, String), faceTurnedDown }

    private let lock = NSLock()
    private var answer: Answer
    private var held: [CheckedContinuation<Void, Never>] = []
    private var holding = false
    private var seen: [String] = []
    private var readable = true

    init(_ answer: Answer) { self.answer = answer }

    var types: [String] { lock.withLock { seen } }

    func use(_ next: Answer) { lock.withLock { answer = next } }

    func readsWork(_ works: Bool) { lock.withLock { readable = works } }

    func holdReads() { lock.withLock { holding = true } }

    func releaseReads() {
        let waiting = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            holding = false
            defer { held = [] }
            return held
        }
        waiting.forEach { $0.resume() }
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let type = body["type"] as? String ?? ""
        let current = lock.withLock { () -> Answer in
            seen.append(type)
            return answer
        }
        guard type != "approval.respond" else {
            switch current {
            case .recorded: return reply(#"{"payload":{}}"#)
            case .changed: return HTTPExchangeResponse(status: 409, body: Data(#"{"error":{"code":"CONFLICT"}}"#.utf8))
            case .offline: throw URLError(.notConnectedToInternet)
            case let .refused(status, code): return HTTPExchangeResponse(status: status, body: Data(#"{"error":{"code":"\#(code)"}}"#.utf8))
            case .faceTurnedDown: throw NSError(domain: "com.apple.LocalAuthentication", code: -2)
            }
        }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let waits = lock.withLock { () -> Bool in
                if holding { held.append(continuation) }
                return holding
            }
            if !waits { continuation.resume() }
        }
        guard lock.withLock({ readable }) else { throw URLError(.notConnectedToInternet) }
        switch type {
        case "waiting.read": return reply(#"{"payload":{"count":1,"agents":[],"projects":[]}}"#)
        case "waiting.handled.read": return reply(#"{"payload":{"batches":[],"projects":[]}}"#)
        case "approval.list": return reply(#"{"payload":{"itemRefs":["apr_1"],"nextCursor":null}}"#)
        case "approval.detail": return reply(#"{"payload":\#(ApprovalAnswerTests.approvalJSON)}"#)
        case "memory.rules.read": return reply(#"{"payload":{"allowanceDays":7}}"#)
        default: return HTTPExchangeResponse(status: 404, body: Data("{}".utf8))
        }
    }

    private func reply(_ json: String) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: 200, body: Data(json.utf8))
    }
}

@MainActor
final class ApprovalAnswerTests: XCTestCase {
    nonisolated static let approvalJSON = """
    {"approvalRequestId":"apr_1","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"medium",
     "recentAuthenticationRequired":false,"requestedAt":"2026-11-13T06:38:00.000Z","expiresAt":"2026-11-13T06:48:00.000Z","decidedAt":null,
     "display":{"displayTitle":"t","askedBecause":{"kind":"no_rule_allows"}},
     "intent":{"capabilityRef":"mail","operation":"mail.send","threadId":"thr_1","runId":"run_1","intentId":"code:write-file"}}
    """

    private func unread(_ server: ApprovalServer) throws -> DeviceActionsModel {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try XCTUnwrap(URL(string: "https://himawari.example.test")), deviceId: "dev_phone", deviceKey: try SoftwareKeySigner()))
        let api = DeviceAPI(http: http)
        let store = MemoryLocalStore()
        let executor = DeviceActionExecutor(transport: api, journal: DeviceActionJournal(store: store), handlers: [])
        return DeviceActionsModel(api: api, executor: executor, confirm: try SoftwareKeySigner(), store: store)
    }

    private func loaded(_ server: ApprovalServer) async throws -> (DeviceActionsModel, PendingApproval) {
        let model = try unread(server)
        await model.refresh()
        return (model, try XCTUnwrap(model.pending.first))
    }

    func testNothingIsCalledEmptyBeforeItWasRead() async throws {
        let server = ApprovalServer(.recorded)
        server.readsWork(false)
        let model = try unread(server)
        XCTAssertEqual(model.pendingPhase, .loading)
        XCTAssertEqual(model.handledPhase, .loading)
        await model.refresh()
        await model.loadHandled()
        XCTAssertEqual(model.pendingPhase, .failed)
        XCTAssertNil(model.knownWaitingCount, "a list that was not read is counted as a number")
        XCTAssertEqual(model.handledPhase, .failed)
        server.readsWork(true)
        await model.tryAgain()
        XCTAssertEqual(model.pendingPhase, .loaded)
        XCTAssertEqual(model.knownWaitingCount, 1)
        XCTAssertEqual(model.handledPhase, .loaded)
        XCTAssertEqual(model.pending.map(\.id), ["apr_1"])
    }

    func testListsThatWereReadStayWhenReadingThemAgainFails() async throws {
        let server = ApprovalServer(.recorded)
        let (model, _) = try await loaded(server)
        server.readsWork(false)
        await model.refresh()
        XCTAssertEqual(model.pendingPhase, .loaded)
        XCTAssertEqual(model.pending.map(\.id), ["apr_1"])
    }

    func testAnAnswerThatWasNotSentKeepsTheRequestSaysWhyAndCanBeTriedAgain() async throws {
        let server = ApprovalServer(.offline)
        let (model, approval) = try await loaded(server)
        let sent = await model.respond(approval, approved: true)
        XCTAssertFalse(sent)
        XCTAssertEqual(model.pending.map(\.id), ["apr_1"])
        XCTAssertEqual(model.notices["apr_1"]?.text, DeviceActionsText.notSent)
        XCTAssertTrue(model.busy.isEmpty)
        XCTAssertEqual(model.runsToShow, ["run_1"])
        await model.reading?.value
        XCTAssertEqual(model.notices["apr_1"]?.text, DeviceActionsText.notSent)

        server.use(.recorded)
        let again = await model.respond(approval, approved: true)
        XCTAssertTrue(again)
        XCTAssertNil(model.notices["apr_1"])
        XCTAssertEqual(model.pending, [])
        XCTAssertEqual(model.runsToShow, [])
    }

    func testAnAnswerThatGotThroughAndFailedNeverBlamesTheNetwork() async throws {
        let cases: [(ApprovalServer.Answer, String)] = [
            (.refused(403, "PORT_NOT_AUTHORITATIVE"), DeviceActionsText.refused),
            (.refused(500, "INTERNAL"), DeviceActionsText.refused),
            (.refused(403, "DEVICE_GATEWAY_CONFIRM_REQUIRED"), DeviceActionsText.needsFace),
            (.refused(404, "PORT_NOT_FOUND"), DeviceActionsText.changed),
            (.faceTurnedDown, DeviceActionsText.needsFace),
        ]
        for (answer, words) in cases {
            let (model, approval) = try await loaded(ApprovalServer(answer))
            let sent = await model.respond(approval, approved: true)
            XCTAssertFalse(sent)
            XCTAssertEqual(model.notices["apr_1"]?.text, words, "\(answer)")
            XCTAssertNotEqual(words, DeviceActionsText.notSent)
        }
        XCTAssertEqual(DeviceActionsText.why(CocoaError(.coderInvalidValue)), DeviceActionsText.failed)
    }

    func testAnAnswerLetsGoOfTheButtonsBeforeTheListsAreReadAgain() async throws {
        let server = ApprovalServer(.recorded)
        let (model, approval) = try await loaded(server)
        server.holdReads()
        let sent = await model.respond(approval, approved: true)
        XCTAssertTrue(sent)
        XCTAssertEqual(model.pending, [])
        XCTAssertTrue(model.busy.isEmpty)
        XCTAssertTrue(model.notices.isEmpty)
        XCTAssertEqual(model.waitingCount, 0)
        server.releaseReads()
        await model.reading?.value
        XCTAssertEqual(model.pending, [], "a list read before the answer landed brought the answered request back")
        XCTAssertGreaterThan(server.types.filter { $0 == "approval.list" }.count, 1, "the lists were not read again")
    }

    func testARequestThatChangedMeanwhileSaysSoAndComesBackIfItStillWaits() async throws {
        let server = ApprovalServer(.changed)
        let (model, approval) = try await loaded(server)
        let sent = await model.respond(approval, approved: true)
        XCTAssertFalse(sent)
        XCTAssertEqual(model.notices["apr_1"]?.text, DeviceActionsText.changed)
        XCTAssertEqual(model.runsToShow, ["run_1"])
        await model.reading?.value
        XCTAssertEqual(model.pending.map(\.id), ["apr_1"])
    }
}
