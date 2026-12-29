import HimawariCore
import HimawariDesign
import SwiftUI

public struct ProjectChatWords: Sendable, Equatable {
    public let placeholder: String
    public let emptyNote: String?
}

public struct ProjectLinks {
    let say: (String) -> Void
    let steps: (@MainActor (_ threadId: String) -> AnyView?)?
    let chat: (@MainActor (_ threadId: String, _ words: ProjectChatWords) -> AnyView)?
    let tell: (@MainActor (_ threadId: String, _ words: String) -> Void)?

    public init(
        say: @escaping (String) -> Void,
        steps: (@MainActor (_ threadId: String) -> AnyView?)? = nil,
        chat: (@MainActor (_ threadId: String, _ words: ProjectChatWords) -> AnyView)? = nil,
        tell: (@MainActor (_ threadId: String, _ words: String) -> Void)? = nil
    ) {
        self.say = say
        self.steps = steps
        self.chat = chat
        self.tell = tell
    }
}

struct ProjectsPage: View {
    let store: ProjectsStore

    var body: some View {
        GroupedPage(M.projectsTitle) {
            ForEach(store.projects) { project in
                NavigationLink(value: HerPage.Page.project(project.projectId)) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(project.name)
                            .foregroundStyle(Color.hmText)
                        Text(M.projectSummary(project))
                            .font(.subheadline)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
                .accessibilityIdentifier("projects.row")
            }
        }
        .overlay {
            if store.projects.isEmpty {
                switch store.phase {
                case .loading: ProgressView()
                case .failed: ContentUnavailableView(M.projectsLoadFailed, systemImage: "exclamationmark.triangle")
                default: ContentUnavailableView(M.projectsEmpty, systemImage: "chevron.left.forwardslash.chevron.right")
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
    }
}

struct ProjectDetailPage: View {
    let store: ProjectsStore
    let projectId: String
    let links: ProjectLinks
    @State private var page: ProjectPage?
    @State private var failed = false
    @State private var canOpenNow = false
    @State private var running: ProjectRunning?

    var body: some View {
        ProjectFrame(page?.name ?? store.projects.first { $0.projectId == projectId }?.name ?? "") {
            if let page, let opens {
                ProjectOpenButton { running = ProjectRunning(threadId: opens.threadId, version: opens.version, name: page.name) }
            }
        } sections: {
            if let page {
                if page.hasSeveralLines {
                    ProjectLinesSections(store: store, page: page, links: links)
                }
                if !page.requirements.isEmpty {
                    Section {
                        ForEach(Array(page.requirements.enumerated()), id: \.offset) { _, requirement in
                            ProjectRequirementRow(store: store, projectId: projectId, requirement: requirement)
                        }
                    } header: {
                        Text(M.projectRequirements(page)).foregroundStyle(Color.hmMuted)
                    }
                }
                if let threadId = page.threadId {
                    code(page, threadId: threadId)
                }
                if let github = page.github {
                    ProjectGithubSection(store: store, page: page, github: github, links: links, reload: load)
                }
                ProjectVersionsSection(store: store, page: page, links: links)
                Section {
                    HerLinkLabel(title: M.projectSpent(page), icon: .hourglass)
                } header: {
                    Text(M.projectAbout).foregroundStyle(Color.hmMuted)
                } footer: {
                    Text(M.projectAskInChat).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .overlay {
            if page == nil {
                if failed {
                    ContentUnavailableView(M.projectLoadFailed, systemImage: "exclamationmark.triangle")
                } else {
                    ProgressView()
                }
            }
        }
        .refreshable { await load() }
        .task { await load() }
        .projectRunning($running, access: store.program)
    }

    private var opens: ProjectOpens? {
        guard let page else { return nil }
        if page.program != nil, let opens = page.opens { return opens }
        guard canOpenNow, let threadId = page.threadId else { return nil }
        return ProjectOpens(threadId: threadId, version: nil)
    }

    @ViewBuilder
    private func code(_ page: ProjectPage, threadId: String) -> some View {
        let latest = page.newestFirst.first
        Section {
            if let latest {
                PageLink {
                    ProjectChangesPage(store: store, projectId: page.projectId, projectName: page.name, source: .version(latest.number), links: links)
                } label: {
                    HerLinkLabel(title: M.projectChanges, icon: .pencil)
                }
            }
            if page.state != .done, !page.hasSeveralLines {
                PageLink {
                    ProjectChangesPage(store: store, projectId: page.projectId, projectName: page.name, source: .version(nil), links: links)
                } label: {
                    HerLinkLabel(title: M.projectChangesNow, icon: .pencilPlus)
                }
            }
            PageLink {
                ProjectPlacePage(store: store, projectId: page.projectId, version: page.state == .done ? latest?.number : nil, path: "")
            } label: {
                HerLinkLabel(title: M.projectFiles, icon: .folder)
            }
            if page.state.isBusy, !page.hasSeveralLines {
                PageLink {
                    ProjectOutputPage(store: store, projectId: page.projectId)
                } label: {
                    HerLinkLabel(title: M.projectOutput, icon: .terminal2)
                }
                .accessibilityIdentifier("project.output.open")
            }
            if !page.hasSeveralLines, let steps = links.steps?(threadId) {
                PageLink {
                    steps
                } label: {
                    HerLinkLabel(title: M.projectSteps, icon: .listCheck)
                }
            }
        } header: {
            Text(M.projectCode).foregroundStyle(Color.hmMuted)
        }
    }

    private func load() async {
        do {
            let found = try await store.page(projectId)
            page = found
            failed = false
            if found.program == nil, found.state == .working, let threadId = found.threadId {
                let view = try? await store.program.look(threadId, nil)
                canOpenNow = view?.programs.isEmpty == false
            }
        } catch {
            failed = page == nil
        }
    }
}

private struct ProjectFrame<Top: View, Sections: View>: View {
    let title: String
    let top: Top
    let sections: Sections

    init(_ title: String, @ViewBuilder top: () -> Top, @ViewBuilder sections: () -> Sections) {
        self.title = title
        self.top = top()
        self.sections = sections()
    }

    var body: some View {
        #if os(macOS)
        DetailPane(title) {
            top
            DetailSections { sections }
        }
        #else
        GroupedPage(title) {
            top
            sections
        }
        #endif
    }
}

struct ProjectOpenButton: View {
    let action: () -> Void

    var body: some View {
        #if os(macOS)
        DetailButtons {
            Button(M.projectOpen, action: action)
                .prominentButton()
                .accessibilityIdentifier("project.open")
        }
        #else
        Section {
            Button(action: action) {
                Text(M.projectOpen)
                    .frame(maxWidth: .infinity)
            }
            .prominentButton()
            .controlSize(.large)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("project.open")
        }
        #endif
    }
}

struct ProjectRequirementRow: View {
    let store: ProjectsStore
    let projectId: String
    let requirement: ProjectRequirement

    var body: some View {
        if let check = requirement.check {
            PageLink {
                ProjectProofPage(store: store, projectId: projectId, check: check)
            } label: {
                label
            }
        } else {
            label
        }
    }

    private var label: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(requirement.text)
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(2)
                }
            }
        } icon: {
            RowIcon(ProjectOutcomeLook.icon(requirement.outcome))
        }
        .accessibilityElement(children: .combine)
    }

    private var detail: String? {
        switch requirement.outcome {
        case .met: nil
        case .unmet: requirement.reason
        case .unchecked: requirement.reason ?? M.projectUnchecked
        case nil: M.projectNotCheckedYet
        }
    }
}

enum ProjectOutcomeLook {
    static func icon(_ outcome: ProjectOutcome?) -> IconName {
        switch outcome {
        case .met: .check
        case .unmet, .unchecked: .alertTriangle
        case nil: .hourglass
        }
    }
}

struct ProjectVersionsSection: View {
    let store: ProjectsStore
    let page: ProjectPage
    let links: ProjectLinks

    var body: some View {
        if !page.versions.isEmpty {
            Section {
                ForEach(page.newestFirst) { version in
                    PageLink {
                        ProjectVersionPage(store: store, page: page, version: version, links: links)
                    } label: {
                        ProjectVersionRow(version: version)
                    }
                }
            } header: {
                Text(M.projectVersions).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

private struct ProjectVersionRow: View {
    let version: ProjectVersion

    var body: some View {
        LabeledContent {
            Text(version.createdAt.formatted(.dateTime.month().day().hour().minute()))
                .foregroundStyle(Color.hmMuted)
        } label: {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(version.title)
                        .foregroundStyle(Color.hmText)
                    Text(M.fileVersion(version.number))
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                }
            } icon: {
                RowIcon(.history)
            }
        }
    }
}

struct ProjectVersionPage: View {
    let store: ProjectsStore
    let page: ProjectPage
    let version: ProjectVersion
    let links: ProjectLinks

    @State private var running: ProjectRunning?

    private var isLatest: Bool { page.newestFirst.first?.number == version.number }

    var body: some View {
        GroupedPage(version.title) {
            if version.program != nil, !page.state.isBusy {
                ProjectOpenButton { running = ProjectRunning(threadId: version.threadId, version: version.number, name: version.title) }
            }
            Section {
                PageLink {
                    ProjectChangesPage(store: store, projectId: page.projectId, projectName: page.name, source: .version(version.number), links: links)
                } label: {
                    HerLinkLabel(title: M.projectChanges, icon: .pencil)
                }
                PageLink {
                    ProjectPlacePage(store: store, projectId: page.projectId, version: version.number, path: "")
                } label: {
                    HerLinkLabel(title: M.projectFiles, icon: .folder)
                }
            }
            if !isLatest, !page.state.isBusy {
                Section {
                    Button(M.projectGoBack) {
                        links.say(M.projectGoBackWords(project: page.name, version: version.number))
                    }
                } footer: {
                    Text(M.projectGoBackNote).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .projectRunning($running, access: store.program)
    }
}
