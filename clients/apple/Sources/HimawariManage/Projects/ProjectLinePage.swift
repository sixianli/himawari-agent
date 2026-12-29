import HimawariCore
import HimawariDesign
import SwiftUI

struct ProjectLinesSections: View {
    let store: ProjectsStore
    let page: ProjectPage
    let links: ProjectLinks

    var body: some View {
        ForEach(page.lineGroups, id: \.group) { group, lines in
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
                Text(M.projectLineGroup(group)).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func row(_ line: ProjectLine) -> some View {
        ProjectTwoLines(title: line.title, detail: M.projectLineState(line.state, after: line.after), icon: ProjectLineLook.icon(line.state))
    }
}

enum ProjectLineLook {
    static func icon(_ state: ProjectState) -> IconName {
        switch state.group {
        case .needsYou: .alertTriangle
        case .working: .pencil
        case .merging: .gitPullRequest
        case .merged: .check
        }
    }
}

struct ProjectLineDetailPage: View {
    let store: ProjectsStore
    let project: ProjectPage
    let threadId: String
    let title: String
    let links: ProjectLinks
    var heading: String?
    @State private var line: ProjectLinePage?
    @State private var failed = false
    @State private var merging = false
    @State private var mergeFailed = false

    var body: some View {
        GroupedPage(heading ?? line?.title ?? title) {
            if let line {
                now(line)
                if let conflict = line.conflict { told(conflict) }
                if !line.plannedSteps.isEmpty { steps(line) }
                if line.changedHands || !line.exchanges.isEmpty { course(line) }
                if !line.fixes.isEmpty { fixes(line.fixes) }
                if let pull = line.pull { checks(pull) }
                if !line.requirements.isEmpty {
                    Section {
                        ForEach(Array(line.requirements.enumerated()), id: \.offset) { _, requirement in
                            ProjectRequirementRow(store: store, projectId: line.projectId, requirement: requirement)
                        }
                    } header: {
                        Text(M.projectLineRequirements).foregroundStyle(Color.hmMuted)
                    }
                }
                code(line)
            }
        }
        .overlay {
            if line == nil {
                if failed {
                    ContentUnavailableView(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
                } else {
                    ProgressView()
                }
            }
        }
        .refreshable { await load() }
        .task { await load() }
        .alert(M.projectNotMerged, isPresented: $mergeFailed) {}
        .accessibilityIdentifier("project.line.page")
    }

    private func now(_ line: ProjectLinePage) -> some View {
        Section {
            ProjectTwoLines(title: M.projectLineState(line.state, after: line.after), detail: line.branch.map(M.projectBranch), icon: ProjectLineLook.icon(line.state))
            if line.pull?.mergeCommit != nil {
                Button(M.projectMerge) { merge(line) }
                    .disabled(merging)
                    .accessibilityIdentifier("project.merge")
            }
        } header: {
            Text(M.projectLineNow).foregroundStyle(Color.hmMuted)
        }
    }

    private func told(_ conflict: ProjectLinePage.Conflict) -> some View {
        Section {
            ProjectSaid(who: M.projectConflictTheirs, text: conflict.theirs)
            ProjectSaid(who: M.projectConflictOurs, text: conflict.ours)
            if let together = conflict.together {
                ProjectSaid(who: M.projectConflictTogether, text: together)
            }
            if let question = conflict.question {
                Text(question).foregroundStyle(Color.hmText)
                ForEach(conflict.choices, id: \.self) { choice in
                    Button(choice) {
                        links.say(M.projectConflictAnswer(project: project.name, line: line?.title ?? title, choice: choice))
                    }
                }
            }
        } header: {
            Text(conflict.question == nil ? M.projectConflictSolved : M.projectConflictAsks).foregroundStyle(Color.hmMuted)
        }
    }

    private func steps(_ line: ProjectLinePage) -> some View {
        Section {
            ForEach(Array(line.plannedSteps.enumerated()), id: \.offset) { _, step in
                Label {
                    Text(step.text).foregroundStyle(Color.hmText)
                } icon: {
                    RowIcon(step.done ? .check : step == line.stepNow ? .pencil : .hourglass)
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(M.projectStage(step.done ? .passed : step == line.stepNow ? .now : .later))
            }
        } header: {
            Text(M.projectLineSteps).foregroundStyle(Color.hmMuted)
        }
    }

    private func course(_ line: ProjectLinePage) -> some View {
        Section {
            if line.changedHands {
                Text(M.projectChangedHands).foregroundStyle(Color.hmText)
            }
            ForEach(Array(line.exchanges.enumerated()), id: \.offset) { _, exchange in
                NavigationLink {
                    ProjectExchangePage(exchange: exchange)
                } label: {
                    HerLinkLabel(title: M.projectTalkedOver(with: exchange.with, about: exchange.about))
                }
                .accessibilityIdentifier("project.exchange.row")
            }
        } header: {
            Text(M.projectSteps).foregroundStyle(Color.hmMuted)
        }
    }

    private func fixes(_ fixes: [ProjectLinePage.Fix]) -> some View {
        Section {
            ForEach(Array(fixes.enumerated()), id: \.offset) { _, fix in
                ProjectTwoLines(title: fix.checks.formatted(.list(type: .and, width: .narrow)), detail: fix.fixed ? M.projectFixed : M.projectFixing, icon: fix.fixed ? .check : .hourglass)
            }
        } header: {
            Text(M.projectFixes).foregroundStyle(Color.hmMuted)
        }
    }

    private func checks(_ pull: ProjectPull) -> some View {
        Section {
            ProjectCheckRows(items: pull.items)
            Link(destination: pull.url) {
                HerLinkLabel(title: M.projectPullOnGithub(pull.number), icon: .world)
            }
        } header: {
            Text(M.projectPullChecks).foregroundStyle(Color.hmMuted)
        } footer: {
            Text(pull.items.isEmpty ? M.projectPullNoChecks : M.projectPullLooked(pull.lookedAt))
                .foregroundStyle(Color.hmMuted)
        }
    }

    private func code(_ line: ProjectLinePage) -> some View {
        Section {
            NavigationLink {
                ProjectChangesPage(store: store, projectId: line.projectId, projectName: project.name, source: .line(threadId: threadId, title: line.title), links: links)
            } label: {
                HerLinkLabel(title: M.projectLineChanges, icon: .pencil)
            }
            if line.state.isBusy {
                NavigationLink {
                    ProjectOutputPage(store: store, projectId: line.projectId, threadId: threadId)
                } label: {
                    HerLinkLabel(title: M.projectOutput, icon: .terminal2)
                }
            }
            if let steps = links.steps?(threadId) {
                NavigationLink {
                    steps
                } label: {
                    HerLinkLabel(title: M.projectSteps, icon: .listCheck)
                }
            }
        } header: {
            Text(M.projectCode).foregroundStyle(Color.hmMuted)
        }
    }

    private func merge(_ line: ProjectLinePage) {
        merging = true
        Task {
            do {
                try await store.merge(line)
            } catch {
                mergeFailed = true
            }
            await load()
            merging = false
        }
    }

    private func load() async {
        do {
            line = try await store.line(project.projectId, threadId)
            failed = false
        } catch {
            failed = line == nil
        }
    }
}

struct ProjectSaid: View {
    let who: String
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(who)
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
            Text(text)
                .foregroundStyle(Color.hmText)
        }
        .accessibilityElement(children: .combine)
    }
}
