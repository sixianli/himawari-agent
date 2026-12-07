import Foundation
import Observation

public struct DeveloperOverview: Decodable, Sendable, Equatable {
    public struct TaskTotals: Decodable, Sendable, Equatable {
        public let finished: Int
        public let completed: Int
        public let failed: Int
        public let cancelled: Int
        public let open: Int
    }

    public struct SourceTotals: Decodable, Sendable, Equatable {
        public let source: String
        public let finished: Int
        public let completed: Int
        public let failed: Int
        public let cancelled: Int
        public let open: Int
    }

    public struct DayTotals: Decodable, Sendable, Equatable {
        public let date: String
        public let finished: Int
        public let completed: Int
        public let failed: Int
        public let cancelled: Int
        public let open: Int
    }

    public struct Durations: Decodable, Sendable, Equatable {
        public let count: Int
        public let median: Int
        public let p95: Int
    }

    public struct Tasks: Decodable, Sendable, Equatable {
        public let total: TaskTotals
        public let previousTotal: TaskTotals
        public let successRate: Double?
        public let previousSuccessRate: Double?
        public let bySource: [SourceTotals]
        public let daily: [DayTotals]
        public let completedDurationMs: Durations?
        public let truncated: Bool
        public let stuck: Int
    }

    public struct Count: Decodable, Sendable, Equatable {
        public let name: String
        public let count: Int

        enum CodingKeys: String, CodingKey {
            case status, outcome, rating, createdBy, state, undo, kind, count
        }

        public init(name: String, count: Int) {
            self.name = name
            self.count = count
        }

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            count = try container.decode(Int.self, forKey: .count)
            let keys: [CodingKeys] = [.status, .outcome, .rating, .createdBy, .state, .undo, .kind]
            guard let key = keys.first(where: container.contains) else {
                throw DecodingError.keyNotFound(CodingKeys.status, .init(codingPath: decoder.codingPath, debugDescription: "no name"))
            }
            name = try container.decode(String.self, forKey: key)
        }
    }

    public struct Approvals: Decodable, Sendable, Equatable {
        public let byStatus: [Count]
        public let approvalRate: Double?
        public let medianResponseMs: Int?
    }

    public struct PurposeCalls: Decodable, Sendable, Equatable {
        public let purpose: String
        public let calls: Int
    }

    public struct Model: Decodable, Sendable, Equatable {
        public let provider: String
        public let model: String
        public let calls: Int
        public let inputTokens: Int
        public let outputTokens: Int
        public let cacheReadTokens: Int
        public let cacheHitRate: Double?
        public let estimatedCostUsd: Double?
        public let byPurpose: [PurposeCalls]

        public var key: String { "\(provider)/\(model)" }
    }

    public struct Tool: Decodable, Sendable, Equatable {
        public let tool: String
        public let total: Int
        public let byState: [Count]
    }

    public struct Actions: Decodable, Sendable, Equatable {
        public let byTool: [Tool]
        public let byUndo: [Count]
    }

    public struct Proposals: Decodable, Sendable, Equatable {
        public let byOutcome: [Count]
        public let byRating: [Count]
    }

    public struct ConditionTasks: Decodable, Sendable, Equatable {
        public let byStatus: [Count]
        public let byCreator: [Count]
        public let metCount: Int
    }

    public struct MemoryBatch: Decodable, Sendable, Equatable {
        public let kind: String
        public let status: String
        public let undone: Bool
        public let count: Int
        public let created: Int
        public let updated: Int
        public let trashed: Int
    }

    public struct Memory: Decodable, Sendable, Equatable {
        public let active: Int
        public let changes: [Count]
        public let retired: Int
        public let batches: [MemoryBatch]
    }

    public struct Speed: Decodable, Sendable, Equatable {
        public let firstText: Durations?
        public let previousFirstText: Durations?
    }

    public struct OwnerStops: Decodable, Sendable, Equatable {
        public let finished: Int
        public let stopped: Int
        public let rate: Double?
    }

    public struct MemoryUndo: Decodable, Sendable, Equatable {
        public let batches: Int
        public let undone: Int
        public let rate: Double?
    }

    public struct Quality: Decodable, Sendable, Equatable {
        public let costPerCompletedTaskUsd: Double?
        public let previousCostPerCompletedTaskUsd: Double?
        public let toolCallsPerTask: Durations?
        public let ownerStops: OwnerStops
        public let memoryUndo: MemoryUndo
    }

    public struct ToolCalls: Decodable, Sendable, Equatable {
        public let tool: String
        public let calls: Int
        public let failed: Int
        public let notDispatched: Int
        public let unresolved: Int
        public let duration: Durations?
    }

    public struct CacheDay: Decodable, Sendable, Equatable {
        public let date: String
        public let provider: String
        public let model: String
        public let calls: Int
        public let inputTokens: Int
        public let cacheReadTokens: Int
        public let hitRate: Double?

        public var key: String { "\(provider)/\(model)" }
    }

    public struct Release: Decodable, Sendable, Equatable {
        public let release: String
        public let startedAt: String
        public let date: String
    }

    public struct CacheMiss: Decodable, Sendable, Equatable {
        public let cause: String
        public let count: Int
        public let missedTokens: Int
    }

    public struct ReleaseCache: Decodable, Sendable, Equatable {
        public let release: String
        public let calls: Int
        public let inputTokens: Int
        public let cacheReadTokens: Int
        public let hitRate: Double?
        public let dropped: Bool
        public let misses: [CacheMiss]
    }

    public struct Cache: Decodable, Sendable, Equatable {
        public let floor: Double
        public let drop: Double
        public let hitRate: Double?
        public let previousHitRate: Double?
        public let unreportedCalls: Int
        public let daily: [CacheDay]
        public let releases: [Release]
        public let byRelease: [ReleaseCache]
        public let misses: [CacheMiss]

        public func belowFloor(_ rate: Double?) -> Bool {
            guard let rate else { return false }
            return rate < floor
        }
    }

    public let periodDays: Int
    public let periodChoices: [Int]
    public let since: String
    public let until: String
    public let timeZone: String
    public let ownerCount: Int
    public let activeOwnerCount: Int
    public let previousActiveOwnerCount: Int
    public let tasks: Tasks
    public let approvals: Approvals
    public let models: [Model]
    public let actions: Actions
    public let proposals: Proposals
    public let conditionTasks: ConditionTasks
    public let speed: Speed
    public let tools: [ToolCalls]
    public let quality: Quality
    public let cache: Cache
    public let memory: Memory

    public var approvalTotal: Int { approvals.byStatus.reduce(0) { $0 + $1.count } }
    public var conditionTaskTotal: Int { conditionTasks.byStatus.reduce(0) { $0 + $1.count } }
    public var proposalTotal: Int { proposals.byOutcome.reduce(0) { $0 + $1.count } }
    public var estimatedCostUsd: Double? {
        let priced = models.compactMap(\.estimatedCostUsd)
        return priced.isEmpty ? nil : priced.reduce(0, +)
    }
    public var unpricedModels: [Model] { models.filter { $0.estimatedCostUsd == nil } }
}

@MainActor
@Observable
public final class DeveloperStore {
    public enum Phase: Equatable {
        case loading
        case unsupported
        case loaded(DeveloperOverview)
        case failed
    }

    public private(set) var phase: Phase = .loading
    public private(set) var confirmed = false
    public private(set) var periodDays: Int?

    @ObservationIgnored private let gateway: ManageGateway

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public var overview: DeveloperOverview? {
        if case .loaded(let overview) = phase { return overview }
        return nil
    }

    public func load() async {
        do {
            let payload: JSONValue = ["periodDays": periodDays.map { JSONValue.number(Double($0)) } ?? JSONValue.null]
            let data = try await gateway.read(.v2, "developer.overview.read", payload: payload)
            let overview = try JSONDecoder().decode(Snapshot<DeveloperOverview>.self, from: data).payload
            periodDays = overview.periodDays
            confirmed = true
            phase = .loaded(overview)
        } catch {
            if Self.notInstalled(error) {
                confirmed = false
                phase = .unsupported
            } else {
                phase = .failed
            }
        }
    }

    public func choose(periodDays days: Int) async {
        guard days != periodDays else { return }
        periodDays = days
        await load()
    }

    static func notInstalled(_ error: Error) -> Bool {
        guard let error = error as? ManageGatewayError else { return false }
        switch error {
        case .unknownType, .notOnPhone: return true
        case .rejected(let status, _, _): return status == 501
        case .malformedResponse: return false
        }
    }
}
