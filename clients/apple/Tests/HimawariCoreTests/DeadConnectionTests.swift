import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Glibc)
import Glibc
#else
import Darwin
#endif
import Testing
@testable import HimawariCore

private final class NetworkWhoseFirstConnectionDies: @unchecked Sendable {
    enum Death: Sendable { case neverAnswers, breaks, goesSilent, serverRefuses }

    private let lock = NSLock()
    private var opened: [Int] = []
    private var connections = 1
    let death: Death

    init(_ death: Death) {
        self.death = death
    }

    var connectionOfEachOpen: [Int] { lock.withLock { opened } }

    func newConnection() -> Int {
        lock.withLock {
            connections += 1
            return connections
        }
    }

    func open(on connection: Int) -> Bool {
        lock.withLock {
            opened.append(connection)
            return opened.count == 1 || (connection == 1 && death != .serverRefuses)
        }
    }
}

private struct ConnectionExchange: HTTPExchange {
    let network: NetworkWhoseFirstConnectionDies
    var connection = 1

    func withNewConnections() -> HTTPExchange {
        ConnectionExchange(network: network, connection: network.newConnection())
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        throw HTTPExchangeError.streamingUnsupported
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        guard network.open(on: connection) else {
            return (403, Self.saying(#"{"error":{"code":"DEVICE_REVOKED"}}"#))
        }
        switch network.death {
        case .neverAnswers:
            try await Task.sleep(nanoseconds: 120_000_000_000)
            throw URLError(.timedOut)
        case .breaks:
            throw URLError(.networkConnectionLost)
        case .goesSilent:
            return (200, AsyncThrowingStream { $0.yield(": connected\n\n") })
        case .serverRefuses:
            return (502, Self.saying("{}"))
        }
    }

    private static func saying(_ text: String) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            continuation.yield(text)
            continuation.finish()
        }
    }
}

private final class ServerThatCountsConnections: @unchecked Sendable {
    private let listening: Int32
    private let counted = Counter()
    let port: UInt16

    private final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var total = 0

        func add() { lock.withLock { total += 1 } }
        var value: Int { lock.withLock { total } }
    }

    var connections: Int { counted.value }

    init() throws {
        #if canImport(Glibc)
        let kind = Int32(SOCK_STREAM.rawValue)
        #else
        let kind = SOCK_STREAM
        #endif
        listening = socket(AF_INET, kind, 0)
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let descriptor = listening
        let ready = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { generic in
                bind(descriptor, generic, size) == 0 && listen(descriptor, 8) == 0 && getsockname(descriptor, generic, &size) == 0
            }
        }
        guard ready else { throw URLError(.cannotConnectToHost) }
        port = UInt16(bigEndian: address.sin_port)
        let counted = counted
        Thread.detachNewThread {
            while true {
                let connection = accept(descriptor, nil, nil)
                guard connection >= 0 else { return }
                counted.add()
                Thread.detachNewThread { Self.answerEveryRequest(on: connection) }
            }
        }
    }

    private static func answerEveryRequest(on connection: Int32) {
        var buffer = [UInt8](repeating: 0, count: 4096)
        let answer = Array("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok".utf8)
        while recv(connection, &buffer, buffer.count, 0) > 0 {
            _ = answer.withUnsafeBytes { Foundation.send(connection, $0.baseAddress, $0.count, 0) }
        }
        close(connection)
    }

    deinit {
        shutdown(listening, Int32(SHUT_RDWR))
        close(listening)
    }
}

@Suite struct DeadConnectionTests {
    private func connectionsUsed(_ death: NetworkWhoseFirstConnectionDies.Death, during: (DeviceEventStream, NetworkWhoseFirstConnectionDies) async throws -> Void = { _, _ in }) async throws -> [Int] {
        let network = NetworkWhoseFirstConnectionDies(death)
        let http = DeviceHTTPClient(exchange: ConnectionExchange(network: network), now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let stream = DeviceEventStream(http: http, cursors: nil, heartbeat: { 0 })
        let events = stream.start()
        try await during(stream, network)
        for await _ in events {}
        return network.connectionOfEachOpen
    }

    @Test(.timeLimit(.minutes(1))) func comingBackToTheAppLeavesAConnectionThatNoLongerAnswers() async throws {
        let used = try await connectionsUsed(.neverAnswers) { stream, network in
            while network.connectionOfEachOpen.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
            stream.restartConnection()
        }
        #expect(used == [1, 2])
    }

    @Test(.timeLimit(.minutes(1))) func anOpenThatIsNeverAnsweredIsGivenUpAndTriedOnANewConnection() async throws {
        let used = try await connectionsUsed(.neverAnswers)
        #expect(used == [1, 2])
    }

    @Test(.timeLimit(.minutes(1))) func aBrokenConnectionIsNotUsedAgain() async throws {
        #expect(try await connectionsUsed(.breaks) == [1, 2])
    }

    @Test(.timeLimit(.minutes(1))) func aConnectionThatWentSilentIsNotUsedAgain() async throws {
        #expect(try await connectionsUsed(.goesSilent) == [1, 2])
    }

    @Test(.timeLimit(.minutes(1))) func anErrorAnswerFromTheServerKeepsTheConnection() async throws {
        #expect(try await connectionsUsed(.serverRefuses) == [1, 1])
    }

    @Test func aSlowNetworkGetsLongerOnEachTry() {
        #expect((0...4).map { DeviceEventStream.openAllowance(failures: $0) } == [10, 20, 40, 60, 60])
    }

    @Test func twoStreamsOnTheSameDeadConnectionLeaveItOnce() {
        let network = NetworkWhoseFirstConnectionDies(.breaks)
        let http = DeviceHTTPClient(exchange: ConnectionExchange(network: network))
        let round = http.connectionRound
        http.leaveConnections(of: round)
        http.leaveConnections(of: round)
        #expect(http.connectionRound == round + 1)
        #expect(network.newConnection() == 3)
    }

    @Test(.timeLimit(.minutes(1))) func onlyLeavingConnectionsMakesTheSystemOpenANewOne() async throws {
        let server = try ServerThatCountsConnections()
        let request = URLRequest(url: try #require(URL(string: "http://127.0.0.1:\(server.port)/")))
        let exchange = URLSessionExchange()
        #expect(try await exchange.send(request).status == 200)
        #expect(try await exchange.send(request).status == 200)
        #expect(server.connections == 1)
        #expect(try await exchange.withNewConnections().send(request).status == 200)
        #expect(server.connections == 2)
    }
}
