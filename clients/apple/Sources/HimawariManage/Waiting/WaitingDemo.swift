#if DEBUG
import Foundation
import HimawariCore

@MainActor
public enum WaitingDemo {
    static let agentId = "conn-demo-claude-code"
    private static let server = WaitingDemoServer(approvals: DeviceActionsDemo.pending.count)
    static let gateway = ManageGateway(
        transport: server,
        makeIdentifier: { UUID().uuidString }
    )

    static func unreadable() -> DeviceActionsModel {
        DeviceActionsModel(
            pending: [],
            handled: [],
            recent: [],
            abilityStore: AbilitiesDemoServer.store([]),
            permissions: [],
            waiting: WaitingStore(gateway: ManageGateway(transport: UnreachableServer()))
        )
    }

    public static func actions() -> DeviceActionsModel {
        DeviceActionsModel(
            pending: DeviceActionsDemo.pending,
            handled: DeviceActionsDemo.handled,
            recent: [],
            abilityStore: AbilitiesDemoServer.store(DeviceActionsDemo.abilities),
            permissions: DeviceActionsDemo.permissions(),
            sourceNames: DeviceActionsDemo.sourceNames,
            permissionOfAction: DeviceActionsDemo.permissionOfAction,
            allowanceDays: 7,
            waiting: WaitingStore(gateway: gateway),
            send: { _, approved, _, _ in
                await server.approvalAnswered()
                return .recorded(status: approved ? "approved" : "denied")
            }
        )
    }
}

private struct UnreachableServer: DeviceTransport {
    func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        throw URLError(.notConnectedToInternet)
    }
}

actor WaitingDemoServer: DeviceTransport {
    private struct Proposal {
        let id: String
        let text: String
        let position: Int
        var status = "pending"
        var batchId: String?
        var decidedAt: String?
    }

    private struct Project {
        let id: String
        let name: String
        let notes: Int
        var approval: String
        var decidedAt: String?
    }

    private static let name = "Claude Code"
    private static let receivedAt = "2026-11-13T06:20:00.000Z"
    private var approvals: Int
    private var policy = "ask"
    private var status = "active"
    private var decisions = 0
    private var proposals: [Proposal] = [
        Proposal(id: "p1", text: "写代码时喜欢先写测试", position: 1, status: "committed", batchId: "batch-0", decidedAt: "2026-11-12T03:10:00.000Z"),
        Proposal(id: "p2", text: "提交说明用中文写", position: 2, status: "committed", batchId: "batch-0", decidedAt: "2026-11-12T03:10:00.000Z"),
        Proposal(id: "p3", text: "周三下午不开会", position: 3, status: "rejected", batchId: "batch-0", decidedAt: "2026-11-12T03:10:00.000Z"),
        Proposal(id: "p4", text: "下周去大阪出差，住难波附近", position: 4),
        Proposal(id: "p5", text: "报销单用公司给的模板", position: 5),
        Proposal(id: "p6", text: "正在学做拉花", position: 6),
    ]
    private var projects: [Project] = [
        Project(id: "project-trip", name: "大阪行程", notes: 4, approval: "pending", decidedAt: nil),
        Project(id: "project-blog", name: "旧博客", notes: 9, approval: "approved", decidedAt: "2026-11-11T01:00:00.000Z"),
    ]

    init(approvals: Int) {
        self.approvals = approvals
    }

    func approvalAnswered() { approvals -= 1 }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"demo","expiresAt":"2999-01-01T00:00:00Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        guard case .string(let type)? = body["type"], case .object(let payload)? = body["payload"] else {
            return DeviceResponse(status: 400, body: Data("{}".utf8))
        }
        let answer = await answer(type, payload)
        return DeviceResponse(status: 200, body: try JSONEncoder().encode(JSONValue.object(["payload": answer])))
    }

    private func answer(_ type: String, _ payload: [String: JSONValue]) -> JSONValue {
        switch type {
        case "waiting.read": return waiting()
        case "waiting.agent.read": return .object(agentFields().merging(["items": items(proposals.filter { $0.status == "pending" }), "next": .null]) { _, new in new })
        case "waiting.handled.read": return handled()
        case "waiting.batch.read": return batch(Self.string(payload["batchId"]))
        case "mcp.connections.read": return connections()
        case "mcp.connection.memories.read": return savedMemories()
        case "mcp.connection.change": change(payload)
        case "memory.external.respond": respond(payload)
        case "memory.external.undo": undo(payload)
        case "memory.mcpSync.projectDecide": decide(payload)
        default: break
        }
        return .object([:])
    }

    private static func string(_ value: JSONValue?) -> String {
        if case .string(let text)? = value { text } else { "" }
    }

    private static func flag(_ value: JSONValue?) -> Bool { value == .bool(true) }

    private func now() -> String {
        decisions += 1
        return "2026-11-13T07:00:\(decisions < 10 ? "0" : "")\(decisions).000Z"
    }

    private func items(_ list: [Proposal]) -> JSONValue {
        .array(list.map { ["proposalId": .string($0.id), "text": .string($0.text), "receivedAt": .string(Self.receivedAt)] })
    }

    private func agentFields() -> [String: JSONValue] {
        let pending = proposals.filter { $0.status == "pending" }
        return [
            "connectionId": "conn-demo-claude-code",
            "name": .string(Self.name),
            "total": .number(Double(pending.count)),
            "through": .number(Double(pending.map(\.position).max() ?? 0)),
        ]
    }

    private func waiting() -> JSONValue {
        let pending = proposals.filter { $0.status == "pending" }
        let agents: [JSONValue] = pending.isEmpty ? [] : [
            .object(agentFields().merging([
                "previews": .array(pending.prefix(2).map { .string($0.text) }),
                "receivedAt": .string(Self.receivedAt),
            ]) { _, new in new }),
        ]
        let asked: [JSONValue] = projects.filter { $0.approval == "pending" }.map { project in
            .object(projectFields(project).merging([
                "notes": .number(Double(project.notes)),
                "createdAt": .string(Self.receivedAt),
            ]) { _, new in new })
        }
        return ["count": .number(Double(approvals + agents.count + asked.count)), "agents": .array(agents), "projects": .array(asked)]
    }

    private func projectFields(_ project: Project) -> [String: JSONValue] {
        [
            "connectionId": "conn-demo-claude-code",
            "connectionName": .string(Self.name),
            "projectId": .string(project.id),
            "projectName": .string(project.name),
        ]
    }

    private var batchIds: [String] {
        var ids: [String] = []
        for proposal in proposals {
            if let id = proposal.batchId, !ids.contains(id) { ids.append(id) }
        }
        return ids
    }

    private func batchFields(_ id: String) -> [String: JSONValue] {
        let members = proposals.filter { $0.batchId == id }
        return [
            "batchId": .string(id),
            "connectionId": "conn-demo-claude-code",
            "name": .string(Self.name),
            "saved": .number(Double(members.filter { $0.status == "committed" }.count)),
            "declined": .number(Double(members.filter { $0.status == "rejected" }.count)),
            "decidedAt": .string(members.first?.decidedAt ?? Self.receivedAt),
        ]
    }

    private func handled() -> JSONValue {
        let decided: [JSONValue] = projects.compactMap { project in
            guard let at = project.decidedAt else { return nil }
            return .object(projectFields(project).merging(["approval": .string(project.approval), "decidedAt": .string(at)]) { _, new in new })
        }
        return ["batches": .array(batchIds.map { .object(batchFields($0)) }), "projects": .array(decided)]
    }

    private func batch(_ id: String) -> JSONValue {
        let members = proposals.filter { $0.batchId == id }.map { member -> JSONValue in
            ["proposalId": .string(member.id), "text": .string(member.text), "outcome": member.status == "committed" ? "saved" : "declined"]
        }
        return .object(batchFields(id).merging(["items": .array(members), "next": .null]) { _, new in new })
    }

    private func connections() -> JSONValue {
        [
            "connections": [
                [
                    "id": "conn-demo-claude-code",
                    "name": .string(Self.name),
                    "pushPolicy": .string(policy),
                    "status": .string(status),
                    "clientHost": "claude.ai",
                    "lastSeenAt": .string(Self.receivedAt),
                    "createdAt": "2026-11-01T00:00:00.000Z",
                    "usage": ["reads": 12, "memoryPushes": 2, "ruleProposals": 0],
                    "savedMemories": .number(Double(proposals.filter { $0.status == "committed" }.count)),
                    "projects": .array(projects.map {
                        ["projectId": .string($0.id), "name": .string($0.name), "approval": .string($0.approval), "notes": .number(Double($0.notes))]
                    }),
                ],
            ],
        ]
    }

    private func savedMemories() -> JSONValue {
        let saved = batchIds.reversed().flatMap { id -> [JSONValue] in
            let members = proposals.filter { $0.batchId == id && $0.status == "committed" }
            return members.map { member in
                [
                    "memoryId": .string("memory-\(member.id)"),
                    "text": .string(member.text),
                    "batchId": .string(id),
                    "batchSize": .number(Double(members.count)),
                    "savedAt": .string(member.decidedAt ?? Self.receivedAt),
                ]
            }
        }
        return ["items": .array(saved), "next": .null]
    }

    private func change(_ payload: [String: JSONValue]) {
        if case .string(let chosen)? = payload["pushPolicy"] { policy = chosen }
        if case .string(let chosen)? = payload["status"] { status = chosen }
    }

    private func respond(_ payload: [String: JSONValue]) {
        let keep = Self.flag(payload["keep"])
        var except: Set<String> = []
        if case .array(let left)? = payload["except"] { except = Set(left.map(Self.string)) }
        let at = now()
        for index in proposals.indices where proposals[index].status == "pending" {
            proposals[index].status = keep && !except.contains(proposals[index].id) ? "committed" : "rejected"
            proposals[index].batchId = "batch-\(at)"
            proposals[index].decidedAt = at
        }
    }

    private func undo(_ payload: [String: JSONValue]) {
        let id = Self.string(payload["batchId"])
        let askAgain = Self.flag(payload["askAgain"])
        for index in proposals.indices where proposals[index].batchId == id {
            proposals[index].status = askAgain ? "pending" : "rejected"
            if askAgain {
                proposals[index].batchId = nil
                proposals[index].decidedAt = nil
            }
        }
    }

    private func decide(_ payload: [String: JSONValue]) {
        let id = Self.string(payload["projectId"])
        let at = now()
        for index in projects.indices where projects[index].id == id {
            projects[index].approval = Self.flag(payload["approve"]) ? "approved" : "declined"
            projects[index].decidedAt = at
        }
    }
}
#endif
