import Foundation
import Observation

public enum AgentPushPolicy: String, Codable, Sendable, CaseIterable, Identifiable {
    case ask
    case direct

    public var id: String { rawValue }
}

public enum AgentStatus: String, Codable, Sendable {
    case active
    case paused
    case revoked
}

public enum AgentProjectApproval: String, Decodable, Sendable {
    case pending
    case approved
    case declined
}

public struct AgentProject: Decodable, Sendable, Hashable, Identifiable {
    public let projectId: String
    public let name: String?
    public let approval: AgentProjectApproval
    public let notes: Int

    public var id: String { projectId }
}

public struct AgentMemory: Decodable, Sendable, Hashable, Identifiable {
    public let memoryId: String
    public let text: String
    public let batchId: String
    public let batchSize: Int
    public let savedAt: String

    public var id: String { memoryId }
}

public struct AgentMemoryCursor: Decodable, Sendable, Hashable {
    public let decidedAt: String
    public let batchId: String
    public let position: Int
}

public struct AgentMemoryPage: Decodable, Sendable, Equatable {
    public let items: [AgentMemory]
    public let next: AgentMemoryCursor?
}

public struct AgentMemoryBatch: Sendable, Equatable, Identifiable {
    public let batchId: String
    public let size: Int
    public let savedAt: String
    public var memories: [AgentMemory]

    public var id: String { batchId }

    static func grouped(_ memories: [AgentMemory]) -> [AgentMemoryBatch] {
        var batches: [AgentMemoryBatch] = []
        for memory in memories {
            if let index = batches.firstIndex(where: { $0.batchId == memory.batchId }) {
                batches[index].memories.append(memory)
            } else {
                batches.append(AgentMemoryBatch(batchId: memory.batchId, size: memory.batchSize, savedAt: memory.savedAt, memories: [memory]))
            }
        }
        return batches
    }
}

public struct ConnectedAgent: Decodable, Sendable, Equatable, Identifiable {
    public struct Usage: Decodable, Sendable, Equatable {
        public let reads: Int
        public let memoryPushes: Int
        public let ruleProposals: Int
    }

    public let id: String
    public let name: String
    public let pushPolicy: AgentPushPolicy
    public let status: AgentStatus
    public let clientHost: String?
    public let lastSeenAt: String?
    public let createdAt: String
    public let usage: Usage
    public let savedMemories: Int
    public let projects: [AgentProject]

    var decidedProjects: [AgentProject] { projects.filter { $0.approval != .pending } }
}

public struct AgentGrant: Decodable, Sendable, Equatable, Identifiable {
    public struct Existing: Decodable, Sendable, Equatable {
        public let id: String
        public let name: String
        public let pushPolicy: AgentPushPolicy
    }

    public let id: String
    public let clientName: String
    public let clientHost: String
    public let redirectHost: String
    public let localRedirect: Bool
    public let wantsWrite: Bool
    public let existingConnection: Existing?
    public let expiresAt: String
}

public struct AgentGrantChoice: Sendable, Equatable {
    public var name: String
    public var pushPolicy: AgentPushPolicy
    public var write: Bool
}

@MainActor
@Observable
public final class AgentsStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unavailable
    }

    static let nameCharacters = 64

    public private(set) var phase: Phase = .loading
    public private(set) var agents: [ConnectedAgent] = []
    public private(set) var grants: [AgentGrant] = []
    public private(set) var defaults = AgentGrantDefaults(pushPolicy: .ask)
    public private(set) var working = false

    @ObservationIgnored private let gateway: ManageGateway?
    @ObservationIgnored private var sampleMemories: [String: AgentMemoryPage] = [:]

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    init(agents: [ConnectedAgent]?, grants: [AgentGrant] = [], memories: [String: AgentMemoryPage] = [:]) {
        gateway = nil
        sampleMemories = memories
        self.agents = agents ?? []
        self.grants = grants
        phase = agents == nil ? .unavailable : .loaded
    }

    public var shown: [ConnectedAgent] { agents.filter { $0.status != .revoked } }

    public var available: Bool { phase == .loaded && !shown.isEmpty }

    public func agent(_ id: String) -> ConnectedAgent? {
        agents.first { $0.id == id }
    }

    public func load() async {
        guard let gateway else { return }
        struct Snapshot: Decodable {
            struct Payload: Decodable { let connections: [ConnectedAgent] }
            let payload: Payload
        }
        do {
            agents = try JSONDecoder().decode(Snapshot.self, from: try await gateway.read(.v2, "mcp.connections.read")).payload.connections
            phase = .loaded
        } catch {
            if phase != .loaded { phase = .unavailable }
        }
    }

    func memories(savedBy agentId: String, after: AgentMemoryCursor?) async throws -> AgentMemoryPage {
        guard let gateway else { return sampleMemories[agentId] ?? AgentMemoryPage(items: [], next: nil) }
        let cursor: JSONValue = after.map {
            ["decidedAt": .string($0.decidedAt), "batchId": .string($0.batchId), "position": .number(Double($0.position))]
        } ?? .null
        let data = try await gateway.read(.v2, "mcp.connection.memories.read", payload: ["connectionId": .string(agentId), "after": cursor])
        return try JSONDecoder().decode(Snapshot<AgentMemoryPage>.self, from: data).payload
    }

    func undo(_ batch: AgentMemoryBatch, savedBy agent: ConnectedAgent) async throws {
        try await run(
            "memory.external.undo",
            ["batchId": .string(batch.batchId), "askAgain": .bool(false)],
            reason: M.confirmUndoSavedBatch(agent.name)
        )
    }

    func setProject(_ project: AgentProject, of agent: ConnectedAgent, approved: Bool) async throws {
        try await run(
            "memory.mcpSync.projectDecide",
            [
                "connectionId": .string(agent.id),
                "projectId": .string(project.projectId),
                "approve": .bool(approved),
            ],
            reason: M.confirmProjectNotes(project.name, approve: approved)
        )
    }

    private func run(_ type: String, _ payload: JSONValue, reason: String) async throws {
        guard let gateway else { return }
        working = true
        defer { working = false }
        _ = try await gateway.command(.v2, type, payload: payload, options: ManageCommandOptions(confirmReason: reason))
        await load()
    }

    public func loadGrants() async {
        guard let gateway else { return }
        struct Snapshot: Decodable {
            struct Payload: Decodable {
                let grants: [AgentGrant]
                let defaults: AgentGrantDefaults
            }
            let payload: Payload
        }
        do {
            let snapshot = try JSONDecoder().decode(Snapshot.self, from: try await gateway.read(.v2, "mcp.grants.read"))
            grants = snapshot.payload.grants
            defaults = snapshot.payload.defaults
        } catch {
            return
        }
    }

    public func choice(for grant: AgentGrant) -> AgentGrantChoice {
        AgentGrantChoice(
            name: String((grant.existingConnection?.name ?? grant.clientName).prefix(Self.nameCharacters)),
            pushPolicy: grant.existingConnection?.pushPolicy ?? defaults.pushPolicy,
            write: grant.wantsWrite
        )
    }

    public func approve(_ grant: AgentGrant, _ choice: AgentGrantChoice) async throws {
        guard let gateway else { return }
        working = true
        defer { working = false }
        let name = choice.name.trimmingCharacters(in: .whitespacesAndNewlines)
        _ = try await gateway.command(
            .v2,
            "mcp.grant.approve",
            payload: [
                "grantId": .string(grant.id),
                "name": name.isEmpty ? .null : .string(name),
                "pushPolicy": .string(choice.pushPolicy.rawValue),
                "write": .bool(choice.write),
            ],
            options: ManageCommandOptions(confirmReason: M.agentApproveReason(name.isEmpty ? grant.clientName : name))
        )
        grants.removeAll { $0.id == grant.id }
        await load()
    }

    public func deny(_ grant: AgentGrant) async throws {
        guard let gateway else { return }
        working = true
        defer { working = false }
        _ = try await gateway.command(
            .v2,
            "mcp.grant.deny",
            payload: ["grantId": .string(grant.id)],
            options: ManageCommandOptions(confirmReason: M.agentDenyReason(grant.clientName))
        )
        grants.removeAll { $0.id == grant.id }
    }

    public func change(
        _ agent: ConnectedAgent,
        pushPolicy: AgentPushPolicy? = nil,
        status: AgentStatus? = nil
    ) async throws {
        guard let gateway else { return }
        working = true
        defer { working = false }
        _ = try await gateway.command(
            .v2,
            "mcp.connection.change",
            payload: [
                "connectionId": .string(agent.id),
                "name": .null,
                "capabilities": .null,
                "pushPolicy": pushPolicy.map { JSONValue.string($0.rawValue) } ?? .null,
                "status": status.map { JSONValue.string($0.rawValue) } ?? .null,
            ],
            options: ManageCommandOptions(confirmReason: M.agentChangeReason(agent.name))
        )
        await load()
    }
}

public struct AgentGrantDefaults: Decodable, Sendable, Equatable {
    public let pushPolicy: AgentPushPolicy
}
