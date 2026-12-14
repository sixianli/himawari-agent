import Foundation
import Observation

public struct ServerStatus: Decodable, Sendable, Equatable {
    public struct Dependency: Decodable, Sendable, Equatable {
        public let name: String
        public let required: Bool
        public let status: String
        public let reasonCode: String?
        public let since: String?
        public let alertedAt: String?
    }

    public struct Deployment: Decodable, Sendable, Equatable {
        public let name: String
        public let installedAt: String?
    }

    public struct Host: Decodable, Sendable, Equatable {
        public let cpuCores: Int
        public let cpuUsedPercent: Double
        public let loadAverage: Double
        public let memoryTotalBytes: Int64
        public let memoryAvailableBytes: Int64
        public let uptimeSeconds: Int64
        public let serviceStartedAt: String
    }

    public struct Disk: Decodable, Sendable, Equatable {
        public let availableBytes: Int64
        public let totalBytes: Int64
    }

    public struct MemoryBackground: Decodable, Sendable, Equatable {
        public struct Queue: Decodable, Sendable, Equatable {
            public let name: String
            public let count: Int
            public let oldestAt: String?
            public let more: Bool
            public let late: Bool
        }

        public struct Dream: Decodable, Sendable, Equatable {
            public let state: String
            public let dueSince: String?
            public let lastCompletedAt: String?
            public let ownerMessagesSince: Int
            public let ownerMessagesNeeded: Int
            public let late: Bool
        }

        public struct Retry: Decodable, Sendable, Equatable {
            public let name: String
            public let failures: Int
            public let failedAt: String
            public let retryAt: String
            public let code: String
            public let charged: Bool
        }

        public let state: String
        public let since: String?
        public let alertedAt: String?
        public let checkEveryMs: Int
        public let lateAfterMs: Int
        public let lastPassAt: String?
        public let nextPassAt: String?
        public let working: String?
        public let workingSince: String?
        public let queue: [Queue]
        public let dream: Dream?
        public let retries: [Retry]
        public let completedLastDay: Int
        public let gaveUpLastDay: Int
        public let gaveUpAfterAttempts: Int
        public let checkedAt: String
    }

    public let live: Bool
    public let ready: Bool
    public let status: String
    public let dependencies: [Dependency]
    public let deployment: Deployment?
    public let host: Host?
    public let disk: Disk?
    public let memoryBackground: MemoryBackground?
    public let generatedAt: String
}

@MainActor
@Observable
public final class ServerStatusStore {
    public enum Failure: Equatable, Sendable {
        case offline
        case notResponding
        case refused
    }

    public enum Phase: Equatable {
        case loading
        case loaded(ServerStatus)
        case failed(Failure)
    }

    public static let retryAfterFailureSeconds = 10
    public static let refreshWhileReachableSeconds = 5
    static let lastHealthyKey = "himawari.serverStatus.lastHealthyAt"

    public private(set) var phase: Phase = .loading
    public private(set) var lastHealthyAt: Date?
    public private(set) var unreachableSince: Date?

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private let sleep: (Int) async throws -> Void

    public init(
        gateway: ManageGateway,
        defaults: UserDefaults = .standard,
        now: @escaping () -> Date = Date.init,
        sleep: @escaping (Int) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    ) {
        self.gateway = gateway
        self.defaults = defaults
        self.now = now
        self.sleep = sleep
        lastHealthyAt = defaults.object(forKey: Self.lastHealthyKey) as? Date
    }

    init(status: ServerStatus?) {
        gateway = ManageGateway(transport: NoTransport())
        defaults = .standard
        now = Date.init
        sleep = { _ in }
        phase = status.map(Phase.loaded) ?? .failed(.notResponding)
    }

    public func load() async {
        do {
            let data = try await gateway.read(.v2, "server.status.read")
            let status = try JSONDecoder().decode(Snapshot<ServerStatus>.self, from: data).payload
            phase = .loaded(status)
            unreachableSince = nil
            if status.status == "healthy" {
                let checked = now()
                lastHealthyAt = checked
                defaults.set(checked, forKey: Self.lastHealthyKey)
            }
        } catch {
            let failure = Self.failure(error)
            if failure != .offline, unreachableSince == nil { unreachableSince = now() }
            phase = .failed(failure)
        }
    }

    public func keepFresh() async {
        while !Task.isCancelled {
            await load()
            let wait: Int
            if case .loaded = phase { wait = Self.refreshWhileReachableSeconds } else { wait = Self.retryAfterFailureSeconds }
            do { try await sleep(wait) } catch { return }
        }
    }

    static func failure(_ error: Error) -> Failure {
        if let url = error as? URLError {
            switch url.code {
            case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff: return .offline
            default: return .notResponding
            }
        }
        if case ManageGatewayError.rejected(let status, _, _) = error, (400..<500).contains(status) {
            return .refused
        }
        return .notResponding
    }
}

struct NoTransport: DeviceTransport {
    func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        DeviceResponse(status: 503, body: Data())
    }
}
