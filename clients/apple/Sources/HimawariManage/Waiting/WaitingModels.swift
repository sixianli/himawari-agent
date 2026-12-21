import Foundation
import HimawariCore

public struct WaitingAgent: Decodable, Sendable, Hashable, Identifiable {
    public let connectionId: String
    public let name: String
    public let total: Int
    public let through: Int
    public let previews: [String]
    public let receivedAt: String

    public var id: String { connectionId }
}

public struct WaitingProject: Decodable, Sendable, Hashable, Identifiable {
    public let connectionId: String
    public let connectionName: String
    public let projectId: String
    public let projectName: String?
    public let notes: Int
    public let createdAt: String

    public var id: String { "\(connectionId):\(projectId)" }
}

public struct WaitingSnapshot: Decodable, Sendable, Equatable {
    public let count: Int
    public let agents: [WaitingAgent]
    public let projects: [WaitingProject]
}

public struct WaitingAgentPage: Decodable, Sendable, Equatable {
    public struct Item: Decodable, Sendable, Hashable, Identifiable {
        public let proposalId: String
        public let text: String

        public var id: String { proposalId }
    }

    public let name: String
    public let total: Int
    public let through: Int
    public let items: [Item]
    public let next: Int?
}

public struct HandledAgentBatch: Decodable, Sendable, Hashable, Identifiable {
    public let batchId: String
    public let connectionId: String
    public let name: String
    public let saved: Int
    public let declined: Int
    public let decidedAt: String

    public var id: String { batchId }
}

public struct HandledProject: Decodable, Sendable, Hashable, Identifiable {
    public let connectionId: String
    public let connectionName: String
    public let projectId: String
    public let projectName: String?
    public let approval: AgentProjectApproval
    public let decidedAt: String

    public var id: String { "\(connectionId):\(projectId)" }
}

public struct WaitingHandled: Decodable, Sendable, Equatable {
    public let batches: [HandledAgentBatch]
    public let projects: [HandledProject]
}

public struct HandledBatchPage: Decodable, Sendable, Equatable {
    public enum Outcome: String, Decodable, Sendable {
        case saved
        case declined
    }

    public struct Item: Decodable, Sendable, Hashable, Identifiable {
        public let proposalId: String
        public let text: String?
        public let outcome: Outcome

        public var id: String { proposalId }
    }

    public let items: [Item]
    public let next: Int?
}

enum HandledEntry: Identifiable, Equatable {
    case approval(PendingApproval)
    case batch(HandledAgentBatch)
    case project(HandledProject)

    var id: String {
        switch self {
        case .approval(let approval): "approval:\(approval.id)"
        case .batch(let batch): "batch:\(batch.id)"
        case .project(let project): "project:\(project.id)"
        }
    }

    var decidedAt: String {
        switch self {
        case .approval(let approval): approval.decidedAt ?? approval.requestedAt
        case .batch(let batch): batch.decidedAt
        case .project(let project): project.decidedAt
        }
    }

    static func merged(approvals: [PendingApproval], handled: WaitingHandled?) -> [HandledEntry] {
        let entries = approvals.map(HandledEntry.approval)
            + (handled?.batches ?? []).map(HandledEntry.batch)
            + (handled?.projects ?? []).map(HandledEntry.project)
        return entries.sorted { $0.decidedAt > $1.decidedAt }
    }
}
