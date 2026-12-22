import HimawariDesign
import SwiftUI

struct WaitingAgentItemsPage: View {
    let store: WaitingStore
    let agent: WaitingAgent
    let close: () -> Void
    @State private var latest: WaitingAgent?
    @State private var items: [WaitingAgentPage.Item]?
    @State private var left: Set<String> = []
    @State private var failed = false

    private var current: WaitingAgent { latest ?? agent }
    private var chosen: Int { (items?.count ?? 0) - left.count }

    var body: some View {
        List {
            if let items {
                Section {
                    ForEach(items) { item in
                        ChoiceRow(text: item.text, chosen: !left.contains(item.id)) { toggle(item) }
                    }
                } footer: {
                    if let problem = store.notices[agent.id] {
                        Text(problem).foregroundStyle(Color.hmDanger)
                    }
                }
            } else if failed {
                EmptyStateView(Text(M.loadFailed))
                    .frame(minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
                    .outsideRowCard()
            }
        }
        .herList(M.agentSentTitle(agent.name))
        .safeAreaInset(edge: .bottom) {
            if items != nil { answers.pinnedBar("waiting-agent.answers") }
        }
        .task { await load() }
        .refreshable { await reload() }
    }

    private var answers: some View {
        HStack(spacing: 8) {
            Button(M.declineAllMemories) { answer(keep: false) }
                .buttonStyle(.glass)
                .controlSize(.large)
                .buttonSizing(.flexible)
                .accessibilityIdentifier("waiting-agent-decline-all")
            Button(M.saveSomeMemories(chosen)) { answer(keep: true) }
                .prominentButton()
                .controlSize(.large)
                .buttonSizing(.flexible)
                .disabled(chosen == 0)
                .accessibilityIdentifier("waiting-agent-save")
        }
        .disabled(store.busy.contains(agent.id))
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func toggle(_ item: WaitingAgentPage.Item) {
        if left.remove(item.id) == nil { left.insert(item.id) }
    }

    private func load() async {
        do {
            let loaded = try await store.items(from: current)
            items = loaded
            left.formIntersection(loaded.map(\.id))
            failed = false
        } catch {
            if items == nil { failed = true }
        }
    }

    private func reload() async {
        await store.load()
        guard let found = store.agents.first(where: { $0.id == agent.id }) else {
            close()
            return
        }
        latest = found
        await load()
    }

    private func answer(keep: Bool) {
        let except = keep ? (items ?? []).map(\.id).filter(left.contains) : []
        Task {
            if await store.answer(current, keep: keep, except: except) {
                close()
            } else {
                await reload()
            }
        }
    }
}

struct ChoiceRow: View {
    let text: String
    let chosen: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: DesignTokens.Size.rowGap) {
                RowIcon(.circleCheck)
                    .opacity(chosen ? 1 : 0)
                    .background {
                        if !chosen {
                            Circle()
                                .strokeBorder(Color.hmMuted)
                                .padding(RowIcon.size / 8)
                        }
                    }
                Text(text)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(chosen ? Color.hmText : Color.hmMuted)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
