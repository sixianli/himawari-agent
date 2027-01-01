import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

private final class LineThatLosesAnswers: HTTPExchange, @unchecked Sendable {
    enum Turn: Sendable { case lost(URLError.Code), answered(Int, String) }

    private let lock = NSLock()
    private var turns: [Turn]
    private var requests: [URLRequest] = []
    private var moves = 0

    init(_ turns: [Turn]) { self.turns = turns }

    var asked: [URLRequest] { lock.withLock { requests } }
    var moved: Int { lock.withLock { moves } }
    var signatures: [String] { asked.map { $0.value(forHTTPHeaderField: "Signature") ?? "" } }

    func withNewConnections() -> HTTPExchange {
        lock.withLock { moves += 1 }
        return self
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        let turn = lock.withLock { () -> Turn in
            requests.append(request)
            return turns.isEmpty ? .answered(200, "{}") : turns.removeFirst()
        }
        switch turn {
        case let .lost(code): throw URLError(code)
        case let .answered(status, body): return HTTPExchangeResponse(status: status, body: Data(body.utf8))
        }
    }
}

@Suite("[I-270102-wpkh] Whatever the App asks is asked again as the same request when its answer is lost")
struct AnswerLostTests {
    private let origin = URL(string: "https://himawari.example.test")!

    private func client(over line: LineThatLosesAnswers) throws -> DeviceHTTPClient {
        let http = DeviceHTTPClient(exchange: line)
        http.use(DeviceCredentials(origin: origin, deviceId: "dev_phone", deviceKey: try SoftwareKeySigner()))
        return http
    }

    private let change = DeviceRequest(method: "POST", path: "connections/disconnect", body: Data(#"{"connection":"notion"}"#.utf8))

    @Test func aChangeIsSentAgainWithTheSameSignatureOnANewConnection() async throws {
        let line = LineThatLosesAnswers([.lost(.networkConnectionLost), .lost(.timedOut), .answered(200, #"{"disconnected":true}"#)])
        #expect(try await client(over: line).send(change) == Data(#"{"disconnected":true}"#.utf8))
        #expect(Set(line.signatures).count == 1)
        #expect(line.moved == 2)
        #expect(line.asked.map(\.timeoutInterval) == [12, 12, 60])
    }

    @Test func readingIsSignedAnew() async throws {
        let line = LineThatLosesAnswers([.lost(.networkConnectionLost)])
        _ = try await client(over: line).send(DeviceRequest(method: "GET", path: "devices"))
        #expect(Set(line.signatures).count == 2)
    }

    @Test(arguments: [
        #"{"error":{"code":"DEVICE_NONCE_REPLAYED"}}"#,
        #"{"error":{"code":"DEVICE_SIGNATURE_CLOCK_SKEW","serverTime":"2027-01-01T15:14:08.559Z"}}"#,
    ])
    func whenTheServerNoLongerKnowsTheAnswerTheChangeIsNotMadeTwice(refusal: String) async throws {
        let line = LineThatLosesAnswers([.lost(.networkConnectionLost), .answered(401, refusal)])
        await #expect { try await client(over: line).send(change) } throws: { ($0 as? URLError)?.code == .networkConnectionLost }
        #expect(line.asked.count == 2)
    }

    @Test func aWrongClockIsStillCorrectedOnTheFirstAnswer() async throws {
        let line = LineThatLosesAnswers([.answered(401, #"{"error":{"code":"DEVICE_SIGNATURE_CLOCK_SKEW","serverTime":"2027-01-01T15:14:08.559Z"}}"#)])
        _ = try await client(over: line).send(change)
        #expect(Set(line.signatures).count == 2)
    }

    @Test func withoutANetworkOrWithARefusalItAsksOnce() async throws {
        let offline = LineThatLosesAnswers([.lost(.notConnectedToInternet)])
        await #expect(throws: URLError.self) { try await client(over: offline).send(change) }
        #expect(offline.asked.count == 1)
        let refused = LineThatLosesAnswers([.answered(409, "{}")])
        await #expect(throws: DeviceAPIError.self) { try await client(over: refused).send(change) }
        #expect(refused.asked.count == 1)
    }

    @Test func finishingSignInIsAskedAgainButStartingItIsNot() async throws {
        let finishing = LineThatLosesAnswers([.lost(.networkConnectionLost), .answered(201, "{}")])
        #expect(try await client(over: finishing).unsigned(origin: origin, method: "POST", path: "sign-in/finish", body: Data("{}".utf8)).status == 201)
        #expect(finishing.asked.count == 2)
        let starting = LineThatLosesAnswers([.lost(.networkConnectionLost)])
        await #expect(throws: URLError.self) { try await client(over: starting).unsigned(origin: origin, method: "POST", path: "sign-in/options", body: Data("{}".utf8)) }
        #expect(starting.asked.count == 1)
    }
}
