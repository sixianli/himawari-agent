import HimawariCore
import HimawariDesign
import SwiftUI

extension PendingApproval {
    static let projectCapabilityRef = "owner.project.manage"

    var ordersProject: Bool { intent.capabilityRef == Self.projectCapabilityRef }
}

public struct ProjectChatCard: View {
    let store: ProjectsStore
    let projectId: String
    let progress: @MainActor (_ threadId: String) -> BackgroundWork.Subthread?
    let openPage: @MainActor (_ projectId: String) -> Void
    @State private var canOpenNow = false
    @State private var running: ProjectRunning?

    public init(
        store: ProjectsStore,
        projectId: String,
        progress: @escaping @MainActor (_ threadId: String) -> BackgroundWork.Subthread?,
        openPage: @escaping @MainActor (_ projectId: String) -> Void
    ) {
        self.store = store
        self.projectId = projectId
        self.progress = progress
        self.openPage = openPage
    }

    private var page: ProjectPage? { store.seen[projectId] }

    private var live: BackgroundWork.Subthread? { page?.threadId.flatMap(progress) }

    public var body: some View {
        VStack(spacing: 0) {
            if let page {
                if page.plan?.talkThreadId != nil { ledCard(page) } else { card(page) }
            }
        }
        .task(id: live) { await load() }
        .projectRunning($running, access: store.program)
    }

    private func ledCard(_ page: ProjectPage) -> some View {
        Button { openPage(page.projectId) } label: {
            HStack(spacing: 12) {
                RowIcon(.code)
                VStack(alignment: .leading, spacing: 2) {
                    Text(page.name)
                        .hmType(DesignTokens.TypeScale.navTitle)
                        .foregroundStyle(Color.hmText)
                    ProjectProgressText(page: page)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityHidden(true)
            }
            .modifier(ProjectCardFrame())
        }
        .accessibilityIdentifier("project.card")
    }

    private func card(_ page: ProjectPage) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text(M.projectCardTitle(page))
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                Text(M.projectCardDetail(page, doing: live?.doing?.text))
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
            }
            .accessibilityElement(children: .combine)
            if page.hasSeveralLines, page.state != .done {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(page.lines.enumerated()), id: \.offset) { _, line in
                        ProjectTwoLines(title: line.title, detail: M.projectLineState(line.state, after: line.after), icon: ProjectLineLook.icon(line.state))
                    }
                }
                .hmType(DesignTokens.TypeScale.secondary)
            } else if !page.allMet, !page.requirements.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(page.requirements.enumerated()), id: \.offset) { _, requirement in
                        Label {
                            Text(requirement.text).foregroundStyle(Color.hmText)
                        } icon: {
                            RowIcon(ProjectOutcomeLook.icon(requirement.outcome))
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityValue(M.projectOutcome(requirement.outcome))
                    }
                }
                .hmType(DesignTokens.TypeScale.secondary)
            }
            buttons(page)
        }
        .modifier(ProjectCardFrame())
        .accessibilityIdentifier("project.card")
    }

    @ViewBuilder
    private func buttons(_ page: ProjectPage) -> some View {
        if let threadId = page.threadId, page.state == .working, canOpenNow {
            ButtonPair {
                Button(M.projectPeek) { running = ProjectRunning(threadId: threadId, name: page.name) }
                    .cardButton()
            } other: {
                see(page)
            }
            .controlSize(.large)
        } else if let threadId = page.threadId, page.state == .done, page.program != nil {
            ButtonPair {
                Button(M.projectOpen) { running = ProjectRunning(threadId: page.opens?.threadId ?? threadId, version: page.opens?.version, name: page.name) }
                    .prominentButton()
            } other: {
                see(page)
            }
            .controlSize(.large)
        } else {
            #if os(macOS)
            DetailButtons { see(page) }
            #else
            see(page)
                .controlSize(.large)
                .buttonSizing(.flexible)
            #endif
        }
    }

    private func see(_ page: ProjectPage) -> some View {
        Button(page.state.isBusy ? M.projectSeeProgress : M.projectSee) { openPage(page.projectId) }
            .cardButton()
    }

    private func load() async {
        guard let found = try? await store.page(projectId) else { return }
        guard found.state == .working, let threadId = found.threadId else {
            canOpenNow = false
            return
        }
        guard !canOpenNow else { return }
        let view = try? await store.program.look(threadId, nil)
        canOpenNow = view?.programs.isEmpty == false
    }
}

private extension View {
    func cardButton() -> some View {
        #if os(macOS)
        buttonStyle(.bordered)
        #else
        buttonStyle(.glass)
        #endif
    }
}

private struct ProjectCardFrame: ViewModifier {
    func body(content: Content) -> some View {
        content.himawariCard()
    }
}
