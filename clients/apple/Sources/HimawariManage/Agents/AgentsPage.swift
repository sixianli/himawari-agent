import HimawariCore
import HimawariDesign
import SwiftUI

struct AgentPage: View {
    let store: AgentsStore
    let agentId: String
    let back: () -> Void
    @State private var revoking = false
    @State private var failed = false

    private var shown: ConnectedAgent? {
        store.agent(agentId).flatMap { $0.status == .revoked ? nil : $0 }
    }

    var body: some View {
        GroupedPage(store.agent(agentId)?.name ?? M.agentsTitle) {
            if let agent = shown {
                Section {
                    Picker(M.agentPushLabel, selection: binding(agent, \.pushPolicy) { try await store.change(agent, pushPolicy: $0) }) {
                        ForEach(AgentPushPolicy.allCases) { Text(M.agentPush($0)).tag($0) }
                    }
                    .tint(Color.hmMuted)
                    ServerSwitch(isOn: agent.status == .paused) { paused in
                        await finish { try await store.change(agent, status: paused ? .paused : .active) }
                    } label: {
                        Text(M.agentPaused)
                    }
                }
                .disabled(store.working)
                Section {
                    if let host = agent.clientHost {
                        DetailFact(M.agentFrom, host)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(M.agentFrom)
                            .accessibilityValue(host)
                    }
                    DetailFact(M.agentLastUse, agent.lastSeenAt.flatMap(Timestamp.parse).map { M.relative($0) } ?? M.agentNeverSeen)
                    DetailFact(M.agentPushesLabel, M.times(agent.usage.memoryPushes))
                    NavigationLink(value: HerPage.Page.agentMemories(agentId)) {
                        HerLinkLabel(title: M.agentMemories, value: "\(agent.savedMemories)")
                    }
                    .accessibilityIdentifier("agent-saved-memories")
                }
                if !agent.decidedProjects.isEmpty {
                    Section {
                        ForEach(agent.decidedProjects) { project in
                            ServerSwitch(isOn: project.approval == .approved) { on in
                                await finish { try await store.setProject(project, of: agent, approved: on) }
                            } label: {
                                Text(project.name ?? M.unnamedProject).foregroundStyle(Color.hmText)
                                Text(M.projectNotesCount(project.notes)).foregroundStyle(Color.hmMuted)
                            }
                        }
                    } header: {
                        Text(M.projectNotes).foregroundStyle(Color.hmMuted)
                    } footer: {
                        Text(M.projectNotesFoot).foregroundStyle(Color.hmMuted)
                    }
                    .disabled(store.working)
                }
                Section {
                    Button(M.agentRevoke, role: .destructive) { revoking = true }
                        .foregroundStyle(Color.hmDanger)
                        .disabled(store.working)
                        .accessibilityIdentifier("agent-revoke")
                } footer: {
                    Text(M.agentRevokeDetail).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .task { await store.load() }
        .refreshable { await store.load() }
        .overlay {
            if shown == nil {
                if store.phase == .loading {
                    ProgressView()
                } else {
                    EmptyStateView(Text(M.loadFailed))
                }
            }
        }
        .confirmationDialog(M.agentRevoke, isPresented: $revoking, titleVisibility: .visible) {
            Button(M.agentRevoke, role: .destructive) {
                guard let agent = store.agent(agentId) else { return }
                run {
                    try await store.change(agent, status: .revoked)
                    back()
                }
            }
        } message: {
            Text(M.agentRevokeDetail)
        }
        .alert(M.agentChangeFailed, isPresented: $failed) {}
    }

    private func binding<Value: Equatable>(
        _ agent: ConnectedAgent,
        _ key: KeyPath<ConnectedAgent, Value>,
        change: @escaping @MainActor (Value) async throws -> Void
    ) -> Binding<Value> {
        Binding(
            get: { agent[keyPath: key] },
            set: { value in
                guard value != agent[keyPath: key] else { return }
                run { try await change(value) }
            }
        )
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        Task { await finish(work) }
    }

    private func finish(_ work: @MainActor () async throws -> Void) async {
        do {
            try await work()
        } catch {
            failed = true
        }
    }
}
