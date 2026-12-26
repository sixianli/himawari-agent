#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacProjectsPage: View {
    let store: ProjectsStore
    let links: ProjectLinks
    let opening: HerOpening?
    @State private var selection: String?

    var body: some View {
        ListAndDetail(store.projects.map(\.projectId), selection: $selection) {
            ForEach(store.projects) { project in
                ListedRow(project.projectId) {
                    ListedTitle(project.name, detail: M.projectSummary(project))
                }
            }
        } detail: { projectId in
            PaneStack { ProjectDetailPage(store: store, projectId: projectId, links: links) }
        } nothing: {
            nothing
        }
        .task { await store.load() }
        .onChange(of: opening, initial: true) { _, opening in
            if case .project(let projectId) = opening?.target { selection = projectId }
        }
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
