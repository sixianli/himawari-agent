import HimawariCore
import HimawariDesign
import SwiftUI

struct ConsentChoice {
    let label: String
    let action: () -> Void
}

enum ConsentPlace {
    case chat
    case page
}

struct ConsentFrame<Heading: View, Extra: View, Answers: View>: View {
    var place = ConsentPlace.page
    let notice: String?
    @ViewBuilder let heading: Heading
    @ViewBuilder let extra: Extra
    @ViewBuilder let answers: Answers

    var body: some View {
        switch place {
        case .chat:
            VStack(alignment: .leading, spacing: 14) { parts }
                .himawariCard(padding: EdgeInsets(top: 18, leading: 18, bottom: 18, trailing: 18))
        case .page:
            Section {
                Group { parts }
                    .listRowSeparator(.hidden)
            }
        }
    }

    @ViewBuilder
    private var parts: some View {
        heading
        extra
        if let notice { FailureNote(notice) }
        answers
    }
}

struct ConsentCard<Heading: View, Extra: View>: View {
    var place = ConsentPlace.page
    let busy: Bool
    let notice: String?
    let decline: ConsentChoice
    let confirm: ConsentChoice
    @ViewBuilder let heading: Heading
    @ViewBuilder let extra: Extra

    var body: some View {
        ConsentFrame(place: place, notice: notice) {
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
    var chevron = true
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
            if opens, chevron {
                RowChevron()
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
    var chevron = true
    var wholeLines = false
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ConsentHeadingRow(origin: origin, opens: opens, chevron: chevron) {
            Text(title)
                .hmType(DesignTokens.TypeScale.navTitle)
                .foregroundStyle(Color.hmText)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(opens && !wholeLines && !textSize.isAccessibilitySize ? 2 : nil)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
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
                ConsentHeading(title: M.agentSent(agent.name, agent.total), lines: agent.previews, chevron: false)
            }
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

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
            Text(title).foregroundStyle(Color.hmText)
            Text(outcome)
                .font(.footnote)
                .foregroundStyle(Color.hmMuted)
        }
    }
}
