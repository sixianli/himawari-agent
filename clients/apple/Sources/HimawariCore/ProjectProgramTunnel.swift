#if canImport(Network)
import Foundation
import Network

public struct ProjectProgramTunnelAddress: Sendable, Equatable {
    public let port: UInt16
    public let username: String
    public let password: String

    public var proxy: ProxyConfiguration {
        let endpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port) ?? .any)
        var proxy = ProxyConfiguration(socksv5Proxy: endpoint)
        proxy.applyCredential(username: username, password: password)
        proxy.matchDomains = ProjectProgramTunnel.hosts
        proxy.allowFailover = false
        return proxy
    }
}

public final class ProjectProgramTunnel: Sendable {
    public typealias Connect = @Sendable (_ port: Int) async throws -> any ProjectProgramConnection

    public static let hosts = ["localhost", "127.0.0.1", "::1"]

    private let listener: NWListener
    private let queue = DispatchQueue(label: "win.siyi.himawari.project-program-tunnel")
    private let connect: Connect
    private let username: String
    private let password: String

    public init(connect: @escaping Connect) throws {
        self.connect = connect
        let drawn = (name: RandomToken.base64URL(byteCount: 24), word: RandomToken.base64URL(byteCount: 24))
        username = drawn.name
        password = drawn.word
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: parameters)
    }

    public func start() async throws -> ProjectProgramTunnelAddress {
        listener.newConnectionHandler = { [connect, queue, username, password] connection in
            connection.start(queue: queue)
            Task {
                await Self.serve(SocksClient(connection), username: username, password: password, connect: connect)
            }
        }
        let port = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UInt16, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    continuation.resume(returning: listener.port?.rawValue ?? 0)
                case let .failed(error):
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                case .cancelled:
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: CancellationError())
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
        return ProjectProgramTunnelAddress(port: port, username: username, password: password)
    }

    public func stop() {
        listener.cancel()
    }

    deinit {
        listener.cancel()
    }

    private static func serve(_ client: SocksClient, username: String, password: String, connect: Connect) async {
        defer { client.close() }
        guard let port = try? await client.wantedPort(username: username, password: password),
              let program = try? await connect(port)
        else { return }
        defer { program.close() }
        guard (try? await client.send(SocksReply.connected)) != nil else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                while let data = try? await client.receive(), (try? await program.send(data)) != nil {}
            }
            group.addTask {
                while let data = try? await program.receive() {
                    if data.isEmpty { continue }
                    guard (try? await client.send(data)) != nil else { return }
                }
            }
            await group.next()
            program.close()
            client.close()
        }
    }
}

enum SocksReply {
    static let passwordWanted = Data([5, 2])
    static let noSharedMethod = Data([5, 0xFF])
    static let welcome = Data([1, 0])
    static let wrongPassword = Data([1, 1])
    static let connected = Data([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
    static let notAllowed = Data([5, 2, 0, 1, 0, 0, 0, 0, 0, 0])
}

struct SocksRefused: Error {}

final class SocksClient: Sendable {
    private static let chunkBytes = 64 * 1024
    private let connection: NWConnection

    init(_ connection: NWConnection) {
        self.connection = connection
    }

    func wantedPort(username: String, password: String) async throws -> Int {
        let greeting = try await exactly(2)
        let methods = try await exactly(Int(greeting[1]))
        guard greeting[0] == 5, methods.contains(2) else { return try await refuse(SocksReply.noSharedMethod) }
        try await send(SocksReply.passwordWanted)
        let version = try await exactly(1)
        let givenName = try await counted()
        let givenPassword = try await counted()
        guard version[0] == 1, givenName == Data(username.utf8), givenPassword == Data(password.utf8) else {
            return try await refuse(SocksReply.wrongPassword)
        }
        try await send(SocksReply.welcome)
        let request = try await exactly(4)
        let local = try await namesThisMachine(kind: request[3])
        let port = try await exactly(2)
        guard request[0] == 5, request[1] == 1, local else { return try await refuse(SocksReply.notAllowed) }
        return Int(port[0]) << 8 | Int(port[1])
    }

    func receive() async throws -> Data? {
        try await read(from: 1, to: Self.chunkBytes)
    }

    func send(_ data: Data) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.send(content: data, completion: .contentProcessed { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            })
        }
    }

    func close() {
        connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [connection] _ in
            connection.cancel()
        })
    }

    private func refuse(_ reply: Data) async throws -> Int {
        try await send(reply)
        throw SocksRefused()
    }

    private func namesThisMachine(kind: UInt8) async throws -> Bool {
        switch kind {
        case 1:
            return try await exactly(4)[0] == 127
        case 3:
            let name = String(decoding: try await counted(), as: UTF8.self).lowercased()
            return ProjectProgramTunnel.hosts.contains(name) || name.hasSuffix(".localhost")
        case 4:
            return try await exactly(16) == Data(repeating: 0, count: 15) + [1]
        default:
            return false
        }
    }

    private func counted() async throws -> Data {
        try await exactly(Int(exactly(1)[0]))
    }

    private func exactly(_ count: Int) async throws -> Data {
        if count == 0 { return Data() }
        guard let data = try await read(from: count, to: count), data.count == count else { throw SocksRefused() }
        return Data(data)
    }

    private func read(from minimum: Int, to maximum: Int) async throws -> Data? {
        try await withCheckedThrowingContinuation { continuation in
            connection.receive(minimumIncompleteLength: minimum, maximumLength: maximum) { data, _, _, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: data?.isEmpty == false ? data : nil)
                }
            }
        }
    }
}
#endif
