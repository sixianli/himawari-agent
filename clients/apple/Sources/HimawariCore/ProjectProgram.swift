import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct ProjectProgram: Codable, Sendable, Equatable, Identifiable {
    public enum State: String, Codable, Sendable {
        case ready
        case starting
        case stopped
        case failed
    }

    public let name: String
    public let url: URL
    public let state: State
    public let log: String?

    public var id: String { name }

    public init(name: String, url: URL, state: State, log: String? = nil) {
        self.name = name
        self.url = url
        self.state = state
        self.log = log
    }
}

public struct ProjectProgramView: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable {
        case none
        case unreadable
        case checking
        case waiting
        case known
    }

    public let state: State
    public let programs: [ProjectProgram]

    public init(state: State, programs: [ProjectProgram]) {
        self.state = state
        self.programs = programs
    }
}

public protocol ProjectProgramConnection: Sendable {
    func send(_ data: Data) async throws
    func receive() async throws -> Data?
    func close()
}

public final class WebSocketProjectProgramConnection: ProjectProgramConnection, @unchecked Sendable {
    private static let messageBytes = 1024 * 1024
    private let task: URLSessionWebSocketTask

    public init(request: URLRequest, session: URLSession = .shared) {
        var upgraded = request
        if let url = request.url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            components.scheme = components.scheme == "http" ? "ws" : "wss"
            upgraded.url = components.url
        }
        task = session.webSocketTask(with: upgraded)
        task.maximumMessageSize = Self.messageBytes
        task.resume()
    }

    public func send(_ data: Data) async throws {
        try await task.send(.data(data))
    }

    public func receive() async throws -> Data? {
        do {
            switch try await task.receive() {
            case let .data(data): return data
            case let .string(text): return Data(text.utf8)
            @unknown default: return Data()
            }
        } catch {
            if task.closeCode != .invalid { return nil }
            throw error
        }
    }

    public func close() {
        task.cancel(with: .normalClosure, reason: nil)
    }
}

extension DeviceAPI {
    public func projectProgram(threadId: String, version: Int? = nil) async throws -> ProjectProgramView {
        try decode(ProjectProgramView.self, try await http.send(DeviceRequest(
            method: "GET",
            path: "threads/\(threadId)/program",
            query: Self.programQuery(version)
        )))
    }

    public func openProjectProgram(threadId: String, version: Int? = nil) async throws -> ProjectProgramView {
        try decode(ProjectProgramView.self, try await http.send(DeviceRequest(
            method: "POST",
            path: "threads/\(threadId)/program/open",
            query: Self.programQuery(version),
            body: Data("{}".utf8)
        )))
    }

    static func programQuery(_ version: Int?) -> [URLQueryItem] {
        version.map { [URLQueryItem(name: "version", value: String($0))] } ?? []
    }

    public func connectToProjectProgram(threadId: String, port: Int) async throws -> any ProjectProgramConnection {
        let request = try await http.signedRequest(DeviceRequest(
            method: "GET",
            path: "threads/\(threadId)/program/connection",
            query: [URLQueryItem(name: "port", value: String(port))]
        ))
        return WebSocketProjectProgramConnection(request: request)
    }
}
