#if canImport(Network)
import Foundation
import Network

public struct ProjectProgramPortTaken: Error, Equatable {
    public let port: Int

    public init(port: Int) {
        self.port = port
    }
}

public actor ProjectProgramTunnel {
    public typealias Connect = @Sendable (_ port: Int) async throws -> any ProjectProgramConnection

    private static let hosts: [NWEndpoint.Host] = [.ipv4(.loopback), .ipv6(.loopback)]
    private static let freePortTries = 5

    private let connect: Connect
    private var doors: [LocalDoor] = []

    public init(connect: @escaping Connect) {
        self.connect = connect
    }

    public func start(page: Int, others: [Int]) async throws -> Int {
        await stop()
        do {
            for port in Set(others).subtracting([page]) {
                guard try await open(port, as: port) else { throw ProjectProgramPortTaken(port: port) }
            }
            if try await open(page, as: page) { return page }
            for _ in 0..<Self.freePortTries {
                if try await open(page, as: nil), let door = doors.last { return door.port }
            }
            throw ProjectProgramPortTaken(port: page)
        } catch {
            await stop()
            throw error
        }
    }

    public func stop() async {
        let open = doors
        doors = []
        for door in open { await door.close() }
    }

    private func open(_ target: Int, as wanted: Int?) async throws -> Bool {
        var opened: [LocalDoor] = []
        do {
            for host in Self.hosts {
                opened.append(try await LocalDoor.open(host: host, port: opened.first?.port ?? wanted) { [connect] connection in
                    await Self.serve(LocalClient(connection), target: target, connect: connect)
                })
            }
        } catch is NWError {
            for door in opened { await door.close() }
            return false
        }
        doors += opened
        return true
    }

    private static func serve(_ client: LocalClient, target: Int, connect: Connect) async {
        defer { client.close() }
        guard let program = try? await connect(target) else { return }
        defer { program.close() }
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

private final class LocalDoor: Sendable {
    let port: Int
    private let listener: NWListener

    private init(listener: NWListener, port: Int) {
        self.listener = listener
        self.port = port
    }

    static func open(host: NWEndpoint.Host, port: Int?, serve: @escaping @Sendable (NWConnection) async -> Void) async throws -> LocalDoor {
        let wanted: NWEndpoint.Port
        if let port {
            guard let number = UInt16(exactly: port), let exact = NWEndpoint.Port(rawValue: number) else { throw NWError.posix(.EADDRNOTAVAIL) }
            wanted = exact
        } else {
            wanted = .any
        }
        let queue = DispatchQueue(label: "win.siyi.himawari.project-program-tunnel")
        if wanted != .any, await someoneAnswers(at: .hostPort(host: host, port: wanted), queue: queue) {
            throw NWError.posix(.EADDRINUSE)
        }
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        parameters.requiredLocalEndpoint = .hostPort(host: host, port: wanted)
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            Task { await serve(connection) }
        }
        let opened = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UInt16, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    continuation.resume(returning: listener.port?.rawValue ?? 0)
                case let .failed(error), let .waiting(error):
                    listener.stateUpdateHandler = nil
                    listener.cancel()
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
        return LocalDoor(listener: listener, port: Int(opened))
    }

    private static func someoneAnswers(at endpoint: NWEndpoint, queue: DispatchQueue) async -> Bool {
        let connection = NWConnection(to: endpoint, using: .tcp)
        return await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            connection.stateUpdateHandler = { [connection] state in
                let answered: Bool
                switch state {
                case .ready: answered = true
                case .waiting, .failed, .cancelled: answered = false
                default: return
                }
                connection.stateUpdateHandler = nil
                connection.cancel()
                continuation.resume(returning: answered)
            }
            connection.start(queue: queue)
        }
    }

    func close() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            guard let queue = listener.queue else { return continuation.resume() }
            queue.async { [listener] in
                switch listener.state {
                case .cancelled, .failed:
                    continuation.resume()
                default:
                    listener.stateUpdateHandler = { [listener] state in
                        guard case .cancelled = state else { return }
                        listener.stateUpdateHandler = nil
                        continuation.resume()
                    }
                    listener.cancel()
                }
            }
        }
    }

    deinit {
        listener.cancel()
    }
}

private final class LocalClient: Sendable {
    private static let chunkBytes = 64 * 1024
    private let connection: NWConnection

    init(_ connection: NWConnection) {
        self.connection = connection
    }

    func receive() async throws -> Data? {
        try await withCheckedThrowingContinuation { continuation in
            connection.receive(minimumIncompleteLength: 1, maximumLength: Self.chunkBytes) { data, _, _, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: data?.isEmpty == false ? data : nil)
                }
            }
        }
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
}
#endif
