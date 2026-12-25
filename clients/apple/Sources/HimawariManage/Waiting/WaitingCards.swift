import HimawariCore
import HimawariDesign
import SwiftUI

struct ConsentChoice {
    let label: String
    let action: () -> Void
}

struct ConsentFrame<Heading: View, Extra: View, Answers: View>: View {
    let notice: String?
    @ViewBuilder let heading: Heading
    @ViewBuilder let extra: Extra
    @ViewBuilder let answers: Answers

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            heading
            extra
            if let notice { FailureNote(notice) }
            answers
        }
        .himawariCard(padding: EdgeInsets(top: 18, leading: 18, bottom: 18, trailing: 18))
    }
}

struct ConsentCard<Heading: View, Extra: View>: View {
    let busy: Bool
    let notice: String?
    let decline: ConsentChoice
    let confirm: ConsentChoice
    @ViewBuilder let heading: Heading
    @ViewBuilder let extra: Extra

    var body: some View {
        ConsentFrame(notice: notice) {
            heading
        } extra: {
            extra
        } answers: {
            ButtonPair {
                Button(confirm.label, action: confirm.action).prominentButton()
            } other: {
                Button(decline.label, action: decline.action).buttonStyle(.glass)
            }
            .disabled(busy)
        }
    }
}

struct ConsentHeadingRow<Words: View>: View {
    var origin: String? = nil
    var opens = true
    @ViewBuilder let words: Words

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                words
                if let origin {
                    Text(origin)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
            }
        }
        .contentShape(Rectangle())
    }
}

struct ConsentHeading: View {
    let title: String
    let lines: [String]
    var origin: String? = nil
    var opens = true

    var body: some View {
        ConsentHeadingRow(origin: origin, opens: opens) {
            Text(title)
                .hmType(DesignTokens.TypeScale.navTitle)
                .foregroundStyle(Color.hmText)
                .multilineTextAlignment(.leading)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(opens ? 2 : nil)
                    .multilineTextAlignment(.leading)
            }
        }
    }
}

struct WaitingAgentCard: View {
    let store: WaitingStore
    let agent: WaitingAgent

    var body: some View {
        ConsentCard(
            busy: store.busy.contains(agent.id),
            notice: store.notices[agent.id],
            decline: ConsentChoice(label: M.declineMemories) { Task { await store.answer(agent, keep: false) } },
            confirm: ConsentChoice(label: M.saveMemories) { Task { await store.answer(agent, keep: true) } }
        ) {
            NavigationLink(value: HerPage.Page.waitingAgent(agent)) {
                ConsentHeading(title: M.agentSent(agent.name, agent.total), lines: agent.previews)
            }
            .buttonStyle(.automatic)
            .accessibilityHint(Text(L.text("approval.open")))
        } extra: {}
    }
}

struct WaitingProjectCard: View {
    let store: WaitingStore
    let project: WaitingProject

    var body: some View {
        ConsentCard(
            busy: store.busy.contains(project.id),
            notice: store.notices[project.id],
            decline: ConsentChoice(label: M.declineProject) { Task { await store.answer(project, approve: false) } },
            confirm: ConsentChoice(label: M.approveProject) { Task { await store.answer(project, approve: true) } }
        ) {
            ConsentHeading(
                title: M.projectNotesAsk(project.connectionName),
                lines: [M.projectNotesName(project.projectName), M.projectNotesUse],
                opens: false
            )
            .accessibilityElement(children: .combine)
        } extra: {}
    }
}

struct HandledRow: View {
    let title: String
    let outcome: String
    var opens = true

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(title)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(outcome)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if opens {
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
        .contentShape(Rectangle())
    }
}
