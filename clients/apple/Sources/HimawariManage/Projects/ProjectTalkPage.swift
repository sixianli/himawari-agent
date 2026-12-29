import HimawariCore
import HimawariDesign
import SwiftUI

struct ProjectHomePage: View {
    let store: ProjectsStore
    let projectId: String
    let links: ProjectLinks

    private var page: ProjectPage? { store.seen[projectId] }

    var body: some View {
        if let page, let threadId = page.plan?.talkThreadId, let chat = links.chat {
            VStack(spacing: 0) {
                NavigationLink {
                    ProjectPlanPage(store: store, projectId: projectId, links: links)
                } label: {
                    ProjectStrip(page: page)
                }
                .accessibilityIdentifier("project.strip")
                chat(threadId)
            }
            .background(Color.hmBackground)
            .navigationTitle(page.name)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .task { await keepCurrent() }
        } else {
            ProjectDetailPage(store: store, projectId: projectId, links: links)
        }
    }

    private func keepCurrent() async {
        while !Task.isCancelled {
            _ = try? await store.page(projectId)
            try? await Task.sleep(for: .seconds(20))
        }
    }
}

struct ProjectStrip: View {
    let page: ProjectPage

    var body: some View {
        HStack(spacing: 6) {
            ProjectProgressText(page: page)
            Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                .accessibilityHidden(true)
        }
        .font(.subheadline)
        .foregroundStyle(Color.hmMuted)
        .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget)
        .contentShape(Rectangle())
    }
}

struct ProjectProgressText: View {
    let page: ProjectPage

    var body: some View {
        HStack(spacing: 6) {
            if !page.waitingForYou.isEmpty {
                Circle()
                    .fill(Color.hmWarning)
                    .frame(width: DesignTokens.Size.offlineDot, height: DesignTokens.Size.offlineDot)
                    .accessibilityHidden(true)
            }
            Text(M.projectProgress(page))
                .monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }
}

struct ProjectPlanPage: View {
    let store: ProjectsStore
    let projectId: String
    let links: ProjectLinks
    @State private var running: ProjectRunning?

    private var page: ProjectPage? { store.seen[projectId] }

    var body: some View {
        GroupedPage(M.projectPlan) {
            if let page, let plan = page.plan {
                ProjectLineRows(store: store, page: page, lines: page.waitingForYou, title: M.projectLineGroup(.needsYou), icon: .alertTriangle, links: links)
                if page.program != nil, let opens = page.opens {
                    Section {
                        Button(M.projectOpenThisVersion) { running = ProjectRunning(threadId: opens.threadId, version: opens.version, name: page.name) }
                            .buttonStyle(.bordered)
                            .controlSize(.large)
                            .buttonSizing(.flexible)
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                            .accessibilityIdentifier("project.open")
                    }
                }
                if !plan.stages.isEmpty { stages(plan.stages) }
                ProjectLineRows(store: store, page: page, lines: page.underWay, title: M.projectLineGroup(.working), links: links)
                more(page, plan)
                if let threadId = plan.talkThreadId, !page.underWay.isEmpty, let tell = links.tell {
                    Section {
                        Button(M.projectStopAll) { tell(threadId, M.projectStopAllWords) }
                            .accessibilityIdentifier("project.stopAll")
                    } footer: {
                        Text(M.projectStopAllNote).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .refreshable { _ = try? await store.page(projectId) }
        .task { _ = try? await store.page(projectId) }
        .projectRunning($running, access: store.program)
        .accessibilityIdentifier("project.plan")
    }

    private func stages(_ stages: [ProjectPlan.Stage]) -> some View {
        Section {
            ForEach(Array(stages.enumerated()), id: \.offset) { _, stage in
                Label {
                    Text(stage.title).foregroundStyle(stage.state == .later ? Color.hmMuted : Color.hmText)
                } icon: {
                    RowIcon(ProjectStageLook.icon(stage.state))
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(M.projectStage(stage.state))
            }
        } header: {
            Text(M.projectStages).foregroundStyle(Color.hmMuted)
        }
    }

    private func more(_ page: ProjectPage, _ plan: ProjectPlan) -> some View {
        Section {
            if !page.notStarted.isEmpty || !page.finished.isEmpty {
                NavigationLink {
                    ProjectOtherLinesPage(store: store, projectId: projectId, links: links)
                } label: {
                    HerLinkLabel(title: M.projectOtherLines)
                }
            }
            if !plan.checklist.isEmpty {
                NavigationLink {
                    ProjectChecklistPage(store: store, projectId: projectId)
                } label: {
                    HerLinkLabel(title: M.projectChecklist, value: "\(plan.met)/\(plan.checklist.count)")
                }
                .accessibilityIdentifier("project.checklist")
            }
            if page.threadId != nil {
                NavigationLink {
                    ProjectPlacePage(store: store, projectId: projectId, version: page.newestFirst.first?.number, path: "")
                } label: {
                    HerLinkLabel(title: M.projectPlanFiles)
                }
            }
            if page.github != nil || !page.versions.isEmpty {
                NavigationLink {
                    ProjectCodePage(store: store, projectId: projectId, links: links)
                } label: {
                    HerLinkLabel(title: M.projectCodeAndVersions)
                }
            }
            HerLinkLabel(title: M.projectCost, value: M.projectCostLine(page))
        }
    }
}

enum ProjectStageLook {
    static func icon(_ state: ProjectPlan.Stage.State) -> IconName {
        switch state {
        case .passed: .check
        case .now: .pencil
        case .later: .hourglass
        }
    }
}

private struct ProjectLineRows: View {
    let store: ProjectsStore
    let page: ProjectPage
    let lines: [ProjectLine]
    let title: String
    var icon: IconName? = nil
    let links: ProjectLinks

    var body: some View {
        if !lines.isEmpty {
            Section {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    if let threadId = line.threadId {
                        NavigationLink {
                            ProjectLineDetailPage(store: store, project: page, threadId: threadId, title: line.title, links: links)
                        } label: {
                            row(line)
                        }
                        .accessibilityIdentifier("project.line")
                    } else {
                        row(line)
                    }
                }
            } header: {
                Text(title).foregroundStyle(Color.hmMuted)
            }
        }
    }

    @ViewBuilder
    private func row(_ line: ProjectLine) -> some View {
        if let icon {
            ProjectTwoLines(title: line.title, detail: M.projectLineState(line.state, after: line.after), icon: icon)
        } else if line.state == .waiting || line.state == .stopped || line.state == .stuck || line.state == .unfinished {
            VStack(alignment: .leading, spacing: 2) {
                Text(line.title).foregroundStyle(Color.hmText)
                Text(M.projectLineState(line.state, after: line.after))
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
            }
            .accessibilityElement(children: .combine)
        } else {
            HerLinkLabel(title: line.title)
        }
    }
}

private struct ProjectOtherLinesPage: View {
    let store: ProjectsStore
    let projectId: String
    let links: ProjectLinks

    var body: some View {
        GroupedPage(M.projectOtherLines) {
            if let page = store.seen[projectId] {
                ProjectLineRows(store: store, page: page, lines: page.notStarted, title: M.projectNotStartedLines, links: links)
                ProjectLineRows(store: store, page: page, lines: page.finished, title: M.projectFinishedLines, links: links)
            }
        }
    }
}

private struct ProjectChecklistPage: View {
    let store: ProjectsStore
    let projectId: String

    var body: some View {
        GroupedPage(M.projectChecklist) {
            if let plan = store.seen[projectId]?.plan {
                ForEach(Array(plan.chapters.enumerated()), id: \.offset) { _, chapter in
                    Section {
                        ForEach(Array(chapter.items.enumerated()), id: \.offset) { _, item in
                            Label {
                                Text(item.text).foregroundStyle(Color.hmText)
                            } icon: {
                                RowIcon(item.met ? .check : .hourglass)
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityValue(item.met ? M.projectOutcome(.met) : M.projectNotCheckedYet)
                        }
                    } header: {
                        if let title = chapter.title {
                            Text(title).foregroundStyle(Color.hmMuted)
                        }
                    }
                }
            }
        }
    }
}

private struct ProjectCodePage: View {
    let store: ProjectsStore
    let projectId: String
    let links: ProjectLinks

    var body: some View {
        GroupedPage(M.projectCodeAndVersions) {
            if let page = store.seen[projectId] {
                if let github = page.github {
                    ProjectGithubSection(store: store, page: page, github: github, links: links) {
                        _ = try? await store.page(projectId)
                    }
                }
                ProjectVersionsSection(store: store, page: page, links: links)
            }
        }
    }
}
