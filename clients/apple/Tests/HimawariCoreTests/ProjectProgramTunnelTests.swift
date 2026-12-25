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
    private static let port = 47_123
    private static let page = """
    <!doctype html><title>waiting</title>
    <script>document.title = [location.origin, isSecureContext].join(" ")</script>
    """

    private func tunnel(_ asked: AskedPorts) throws -> ProjectProgramTunnel {
        try ProjectProgramTunnel { port in
            asked.add(port)
            return PageOnTheComputer(page: Self.page)
        }
    }

    @MainActor
    private func title(_ url: String, through proxy: ProxyConfiguration) async throws -> String {
        let store = WKWebsiteDataStore.nonPersistent()
        store.proxyConfigurations = [proxy]
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: configuration)
        view.load(URLRequest(url: try #require(URL(string: url))))
        for _ in 0..<100 {
            if !view.isLoading, let title = view.title, !title.isEmpty { return title }
            try await Task.sleep(for: .milliseconds(100))
        }
        return view.title ?? ""
    }

    @Test @MainActor func aPageRunningOnlyOnTheComputerOpensAtItsOwnLocalAddressAndCountsAsSecure() async throws {
        let asked = AskedPorts()
        let tunnel = try tunnel(asked)
        let address = try await tunnel.start()
        defer { tunnel.stop() }
        let shown = try await title("http://localhost:\(Self.port)/", through: address.proxy)
        #expect(shown == "http://localhost:\(Self.port) true")
        #expect(asked.all.contains(Self.port))
    }

    @Test @MainActor func nothingOpensWithoutThePasswordTheAppMadeForThisOpening() async throws {
        let asked = AskedPorts()
        let tunnel = try tunnel(asked)
        let address = try await tunnel.start()
        defer { tunnel.stop() }
        let guess = ProjectProgramTunnelAddress(port: address.port, username: address.username, password: "guess")
        let shown = try await title("http://localhost:\(Self.port)/", through: guess.proxy)
        #expect(!shown.contains("localhost"))
        #expect(asked.all.isEmpty)
    }

    @Test func theTunnelOnlyLeadsToTheProjectsOwnComputer() async throws {
        let asked = AskedPorts()
        let tunnel = try tunnel(asked)
        let address = try await tunnel.start()
        defer { tunnel.stop() }
        var everywhere = address.proxy
        everywhere.matchDomains = []
        let configuration = URLSessionConfiguration.ephemeral
        configuration.proxyConfigurations = [everywhere]
        configuration.timeoutIntervalForRequest = 10
        let url = try #require(URL(string: "http://example.com/"))
        await #expect(throws: (any Error).self) {
            _ = try await URLSession(configuration: configuration).data(from: url)
        }
        #expect(asked.all.isEmpty)
    }
}
#endif
