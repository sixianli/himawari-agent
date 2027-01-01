import Foundation

public enum PushLanding: Sendable, Equatable {
    public enum Words: Sendable, Equatable {
        case message(String)
        case run(String)
    }

    case chat(Words, threadId: String?, projectId: String?)
    case approval(approvalRequestId: String)
    case tasks
    case device(deviceId: String)
    case dataExport
    case vault
    case agentGrant
    case deviceAction

    init?(_ body: [String: Any]) {
        let text = { (key: String) in body[key] as? String }
        switch text("to") {
        case "message":
            guard let messageId = text("messageId") else { return nil }
            self = .chat(.message(messageId), threadId: text("threadId"), projectId: text("projectId"))
        case "run":
            guard let runId = text("runId"), let threadId = text("threadId") else { return nil }
            self = .chat(.run(runId), threadId: threadId, projectId: text("projectId"))
        case "approval":
            guard let approvalRequestId = text("approvalRequestId") else { return nil }
            self = .approval(approvalRequestId: approvalRequestId)
        case "device":
            guard let deviceId = text("deviceId") else { return nil }
            self = .device(deviceId: deviceId)
        case "tasks": self = .tasks
        case "data_export": self = .dataExport
        case "vault": self = .vault
        case "agent_grant": self = .agentGrant
        case "device_action": self = .deviceAction
        default: return nil
        }
    }

    public var isAlreadyOnScreenInTheMainChat: Bool {
        switch self {
        case let .chat(_, _, projectId): projectId == nil
        case .deviceAction: true
        case .approval, .tasks, .device, .dataExport, .vault, .agentGrant: false
        }
    }
}
