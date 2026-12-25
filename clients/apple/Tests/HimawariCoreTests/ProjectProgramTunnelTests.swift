#if canImport(Network) && canImport(WebKit)
import Foundation
import Network
import Testing
import WebKit
@testable import HimawariCore

private final class PageOnTheComputer: ProjectProgramConnection, @unchecked Sendable {
    private let page: String
    private let lock = NSLock()
    private var request = Data()
    private let replies: AsyncStream<Data>
    private let reply: AsyncStream<Data>.Continuation

    init(page: String) {
        self.page = page
        (replies, reply) = AsyncStream.makeStream()
    }

    func send(_ data: Data) async throws {
        let asked = lock.withLock {
            request += data
            return request.range(of: Data("\r\n\r\n".utf8)) != nil
        }
        guard asked else { return }
        let body = Data(page.utf8)
        reply.yield(Data("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n".utf8))
        reply.yield(body)
        reply.finish()
    }

    func receive() async throws -> Data? {
        for await data in replies { return data }
        return nil
    }

    func close() {
        reply.finish()
    }
}

private final class AskedPorts: @unchecked Sendable {
    private let lock = NSLock()
    private var ports: [Int] = []
    var all: [Int] { lock.withLock { ports } }
    func add(_ port: Int) { lock.withLock { ports.append(port) } }
}

@Suite(.timeLimit(.minutes(1))) struct ProjectProgramTunnelTests {
    private static let page = """
    <!doctype html><title>waiting</title>
    <script>document.title = [location.origin, isSecureContext].join(" ")</script>
    """

    private func tunnel(_ asked: AskedPorts, page: String = Self.page) -> ProjectProgramTunnel {
        ProjectProgramTunnel { port in
            asked.add(port)
            return PageOnTheComputer(page: page)
        }
    }

    @MainActor
    private func title(_ url: String) async throws -> String {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: configuration)
        view.load(URLRequest(url: try #require(URL(string: url))))
        for _ in 0..<100 {
            if !view.isLoading, let title = view.title, !title.isEmpty { return title }
            try await Task.sleep(for: .milliseconds(100))
        }
        return view.title ?? ""
    }

    private func answers(_ address: String) async -> Bool {
        await body(address) != nil
    }

    private func body(_ address: String) async -> String? {
        guard let url = URL(string: address) else { return nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 5
        guard let (data, _) = try? await URLSession(configuration: configuration).data(from: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    @Test @MainActor func aPageRunningOnlyOnTheComputerOpensAtItsOwnLocalAddressAndCountsAsSecure() async throws {
        let asked = AskedPorts()
        let tunnel = tunnel(asked)
        let port = try await tunnel.start(page: 47_123, others: [])
        #expect(port == 47_123)
        #expect(try await title("http://localhost:47123/") == "http://localhost:47123 true")
        #expect(Set(asked.all) == [47_123])
        await tunnel.stop()
    }

    @Test func everyProgramOfTheProjectAnswersAtItsOwnPortAndNothingElseDoes() async throws {
        let asked = AskedPorts()
        let tunnel = tunnel(asked)
        _ = try await tunnel.start(page: 47_124, others: [47_125])
        #expect(await answers("http://127.0.0.1:47125/"))
        #expect(await answers("http://[::1]:47124/"))
        #expect(await !answers("http://127.0.0.1:47126/"))
        #expect(asked.all == [47_125, 47_124])
        await tunnel.stop()
        #expect(await !answers("http://127.0.0.1:47124/"))
    }

    @Test func aPageWhosePortIsTakenHereOpensAtAFreeOneAndStillReachesItsOwn() async throws {
        let other = tunnel(AskedPorts(), page: "someone else's page")
        _ = try await other.start(page: 47_127, others: [])
        let asked = AskedPorts()
        let tunnel = tunnel(asked)
        let port = try await tunnel.start(page: 47_127, others: [])
        #expect(port != 47_127)
        #expect(await body("http://localhost:\(port)/") == Self.page)
        #expect(await body("http://localhost:47127/") == "someone else's page")
        #expect(asked.all == [47_127])
        await tunnel.stop()
        await other.stop()
    }

    @Test func aPortThePageCallsByNumberIsNeverSwappedForAnotherProgramsPort() async throws {
        let other = tunnel(AskedPorts())
        _ = try await other.start(page: 47_128, others: [])
        let tunnel = tunnel(AskedPorts())
        await #expect(throws: ProjectProgramPortTaken(port: 47_128)) {
            _ = try await tunnel.start(page: 47_129, others: [47_128])
        }
        #expect(await !answers("http://127.0.0.1:47129/"))
        await other.stop()
    }

    @Test func aTunnelStartedAgainKeepsTheSamePort() async throws {
        let tunnel = tunnel(AskedPorts())
        #expect(try await tunnel.start(page: 47_130, others: [47_131]) == 47_130)
        #expect(try await tunnel.start(page: 47_130, others: [47_131]) == 47_130)
        #expect(await answers("http://127.0.0.1:47130/"))
        await tunnel.stop()
    }
}
#endif
