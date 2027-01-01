import HimawariCore
import HimawariDesign
import SwiftUI

struct ProjectGithubSection: View {
    let store: ProjectsStore
    let page: ProjectPage
    let github: ProjectGithub
    let links: ProjectLinks
    let reload: @MainActor () async -> Void
    @State private var failed = false

    var body: some View {
        Section {
            if !page.hasSeveralLines, let pull = github.pull, let threadId = page.threadId {
                PageLink {
                    ProjectLineDetailPage(store: store, project: page, threadId: threadId, title: pull.title, links: links)
                } label: {
                    ProjectTwoLines(title: pull.title, detail: M.projectPull(pull), icon: .gitPullRequest)
                }
                .accessibilityIdentifier("project.pull")
            }
            PageLink {
                ProjectMainBranchPage(store: store, projectId: page.projectId, github: github)
            } label: {
                ProjectTwoLines(title: github.repository, detail: github.madeHere ? M.projectRepositoryPrivate : nil, service: .github, icon: .code)
            }
            .accessibilityIdentifier("project.repository")
            ServerSwitch(isOn: github.autoMerge, change: setAutoMerge) {
                Text(M.projectAutoMerge).foregroundStyle(Color.hmText)
            }
            .accessibilityIdentifier("project.autoMerge")
        } header: {
            Text("GitHub").foregroundStyle(Color.hmMuted)
        } footer: {
            Text(M.projectAutoMergeNote)
                .foregroundStyle(Color.hmMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .alert(M.projectNotSaved, isPresented: $failed) {}
    }

    private func setAutoMerge(_ on: Bool) async {
        do {
            try await store.setAutoMerge(page.projectId, on)
            await reload()
        } catch {
            failed = true
        }
    }
}

struct ProjectMainBranchPage: View {
    let store: ProjectsStore
    let projectId: String
    let github: ProjectGithub
    @State private var branch: ProjectMainBranch?
    @State private var failed = false

    var body: some View {
        GroupedPage(github.repository) {
            Section {
                Link(destination: github.url) {
                    HerLinkLabel(title: M.projectOnGithub, service: .github, icon: .world)
                }
            }
            if let branch {
                Section {
                    ProjectCheckRows(items: branch.items)
                } header: {
                    Text(M.projectMainChecks).foregroundStyle(Color.hmMuted)
                } footer: {
                    if branch.items.isEmpty {
                        Text(M.projectPullNoChecks).foregroundStyle(Color.hmMuted)
                    }
                }
                if !branch.merged.isEmpty {
                    Section {
                        ForEach(branch.merged, id: \.number) { merged in
                            Link(destination: merged.url) {
                                ProjectTwoLines(title: merged.title, detail: M.projectMerged(merged), icon: .gitPullRequest)
                            }
                            .accessibilityHint(M.projectOpensGithub)
                        }
                    } header: {
                        Text(M.projectLatelyMerged).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .overlay {
            if branch == nil {
                if failed {
                    UnavailableState(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
                } else {
                    ProgressView()
                }
            }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            branch = try await store.mainBranch(projectId)
            failed = false
        } catch {
            failed = branch == nil
        }
    }
}

struct ProjectCheckRows: View {
    let items: [ProjectPullCheck]

    var body: some View {
        ForEach(Array(items.enumerated()), id: \.offset) { _, check in
            if let url = check.url {
                Link(destination: url) { row(check) }
                    .accessibilityHint(M.projectOpensGithub)
            } else {
                row(check)
            }
        }
    }

    private func row(_ check: ProjectPullCheck) -> some View {
        HerLinkLabel(title: check.name, icon: Self.icon(check.state), value: M.projectPullCheck(check.state))
    }

    private static func icon(_ state: ProjectPullCheckState) -> IconName {
        switch state {
        case .running: .hourglass
        case .passed: .check
        case .failed, .notStarted: .alertTriangle
        }
    }
}

struct ProjectTwoLines: View {
    let title: String
    let detail: String?
    var service: OutsideService? = nil
    let icon: IconName

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        } icon: {
            if let service {
                ServiceLogo(service, fallback: icon)
            } else {
                RowIcon(icon)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

extension OutsideService {
    static let github = OutsideService.site("github.com")
}
