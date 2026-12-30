#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacProjectsPage: View {
    let store: ProjectsStore
    let links: ProjectLinks
    let opening: HerOpening?
    @State private var selection: String?
    @State private var line: ProjectLinePlace?

    var body: some View {
        ListAndDetail(store.projects.map(\.projectId), selection: $selection) {
            ForEach(store.projects) { project in
                ListedRow(project.projectId) {
                    ListedTitle(project.name, detail: M.projectSummary(project))
                }
            }
        } detail: { projectId in
            PaneStack {
                ProjectHomePage(store: store, projectId: projectId, links: links)
                    .pageDestination(item: lineToOpen(in: projectId)) { ProjectMentionedLinePage(store: store, place: $0, links: links) }
            }
        } nothing: {
            nothing
        }
        .task { await store.load() }
        .onChange(of: opening, initial: true) { _, opening in
            switch opening?.target {
            case .project(let projectId):
                selection = projectId
            case .projectLine(let place):
                line = place
                selection = place.projectId
            default:
                break
            }
        }
    }

    private func lineToOpen(in projectId: String) -> Binding<ProjectLinePlace?> {
        Binding(get: { line?.projectId == projectId ? line : nil }, set: { line = $0 })
    }

    @ViewBuilder
    private var nothing: some View {
        switch store.phase {
        case .loading: LoadingState()
        case .loaded: EmptyState(title: M.projectsEmpty, systemImage: "chevron.left.forwardslash.chevron.right")
        case .failed, .unsupported: LoadFailedState(title: M.projectsLoadFailed) { await store.load() }
        }
    }
}
#endif
