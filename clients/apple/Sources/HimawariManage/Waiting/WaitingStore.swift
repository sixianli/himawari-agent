import Accessibility
import Foundation
import Observation

@MainActor
@Observable
public final class WaitingStore {
    public private(set) var snapshot: WaitingSnapshot?
    public private(set) var handled: WaitingHandled?
    public private(set) var busy: Set<String> = []
    public private(set) var notices: [String: String] = [:]
    public private(set) var phase = ReadPhase.loading
    public private(set) var handledPhase = ReadPhase.loading

    @ObservationIgnored private let gateway: ManageGateway?
    @ObservationIgnored private var samples: Samples?
    @ObservationIgnored private(set) var reading: Task<Void, Never>?
    @ObservationIgnored private var changes = 0

    struct Samples {
        var agents: [String: WaitingAgentPage] = [:]
        var batches: [String: HandledBatchPage] = [:]
    }

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    init(snapshot: WaitingSnapshot?, handled: WaitingHandled? = nil, samples: Samples = Samples()) {
        gateway = nil
        self.snapshot = snapshot
        self.handled = handled
        self.samples = samples
        phase = .loaded
        handledPhase = .loaded
    }

    func tryAgain() {
        phase.tryAgain()
        handledPhase.tryAgain()
    }

    public var count: Int? { snapshot?.count }
    public var agents: [WaitingAgent] { snapshot?.agents ?? [] }
    public var projects: [WaitingProject] { snapshot?.projects ?? [] }

    var noticesWithoutCard: [String] {
        let shown = Set(agents.map(\.id) + projects.map(\.id))
        return notices.filter { !shown.contains($0.key) }.sorted { $0.key < $1.key }.map(\.value)
    }

    func oneFewer() {
        changes += 1
        snapshot = snapshot.map { WaitingSnapshot(count: max(0, $0.count - 1), agents: $0.agents, projects: $0.projects) }
    }

    public func load() async {
        guard let gateway else { return }
        let started = changes
        let read = try? await Self.read(gateway, "waiting.read") as WaitingSnapshot
        guard started == changes else { return }
        if let read { snapshot = read }
        phase.finish(read != nil)
    }

    public func loadHandled() async {
        guard let gateway else { return }
        let started = changes
        let read = try? await Self.read(gateway, "waiting.handled.read") as WaitingHandled
        guard started == changes else { return }
        if let read { handled = read }
        handledPhase.finish(read != nil)
    }

    func items(from agent: WaitingAgent) async throws -> [WaitingAgentPage.Item] {
        guard let gateway else { return samples?.agents[agent.id]?.items ?? [] }
        var items: [WaitingAgentPage.Item] = []
        var after = 0
        while true {
            let page: WaitingAgentPage = try await Self.read(gateway, "waiting.agent.read", [
                "connectionId": .string(agent.connectionId),
                "after": .number(Double(after)),
                "through": .number(Double(agent.through)),
            ])
            items += page.items
            guard let next = page.next else { return items }
            after = next
        }
    }

    func items(of batch: HandledAgentBatch) async throws -> [HandledBatchPage.Item] {
        guard let gateway else { return samples?.batches[batch.id]?.items ?? [] }
        var items: [HandledBatchPage.Item] = []
        var after = 0
        while true {
            let page: HandledBatchPage = try await Self.read(gateway, "waiting.batch.read", [
                "batchId": .string(batch.batchId),
                "after": .number(Double(after)),
            ])
            items += page.items
            guard let next = page.next else { return items }
            after = next
        }
    }

    @discardableResult
    func answer(_ agent: WaitingAgent, keep: Bool, except: [String] = []) async -> Bool {
        let kept = agent.total - except.count
        return await send(
            agent.id,
            "memory.external.respond",
            [
                "connectionId": .string(agent.connectionId),
                "through": .number(Double(agent.through)),
                "total": .number(Double(agent.total)),
                "keep": .bool(keep),
                "except": .array(except.map(JSONValue.string)),
            ],
            reason: keep ? M.confirmSaveFromAgent(kept, agent.name) : M.confirmDeclineFromAgent(agent.name)
        )
    }

    @discardableResult
    func answer(_ project: WaitingProject, approve: Bool) async -> Bool {
        await send(
            project.id,
            "memory.mcpSync.projectDecide",
            [
                "connectionId": .string(project.connectionId),
                "projectId": .string(project.projectId),
                "approve": .bool(approve),
            ],
            reason: M.confirmProjectNotes(project.projectName, approve: approve)
        )
    }

    @discardableResult
    func reopen(_ batch: HandledAgentBatch) async -> Bool {
        await send(
            batch.id,
            "memory.external.undo",
            ["batchId": .string(batch.batchId), "askAgain": .bool(true)],
            reason: M.confirmReopenBatch(batch.name)
        )
    }

    private func send(_ id: String, _ type: String, _ payload: JSONValue, reason: String) async -> Bool {
        guard let gateway, !busy.contains(id) else { return false }
        busy.insert(id)
        let shown = Set(agents.map(\.id) + projects.map(\.id))
        notices = notices.filter { $0.key != id && shown.contains($0.key) }
        var notice: String?
        do {
            _ = try await gateway.command(.v2, type, payload: payload, options: ManageCommandOptions(confirmReason: reason))
            remove(id)
        } catch ManageGatewayError.rejected(let status, _, _) where status == 404 || status == 409 {
            notice = DeviceActionsText.changed
        } catch {
            notice = DeviceActionsText.notSent
        }
        if let notice {
            notices[id] = notice
            AccessibilityNotification.Announcement(AttributedString(notice)).post()
        }
        busy.remove(id)
        reading = Task {
            await load()
            await loadHandled()
        }
        return notice == nil
    }

    private func remove(_ id: String) {
        changes += 1
        snapshot = snapshot.map { shown in
            let agents = shown.agents.filter { $0.id != id }
            let projects = shown.projects.filter { $0.id != id }
            let gone = shown.agents.count - agents.count + shown.projects.count - projects.count
            return WaitingSnapshot(count: max(0, shown.count - gone), agents: agents, projects: projects)
        }
        handled = handled.map { WaitingHandled(batches: $0.batches.filter { $0.id != id }, projects: $0.projects) }
    }

    private static func read<Payload: Decodable>(_ gateway: ManageGateway, _ type: String, _ payload: JSONValue = [:]) async throws -> Payload {
        try JSONDecoder().decode(Snapshot<Payload>.self, from: try await gateway.read(.v2, type, payload: payload)).payload
    }
}
