import HimawariCore
import HimawariDesign
import SwiftUI
#if os(macOS)
import AppKit
#endif

struct ProjectSharedFilesPage: View {
    let store: ProjectsStore
    let projectId: String
    #if os(iOS)
    @State private var viewing: FileViewerSession?
    #endif
    @State private var opening: String?
    @State private var openFailed = false

    var body: some View {
        GroupedPage(M.projectPlanFiles) {
            if let files = store.seen[projectId]?.files {
                group(M.projectFilesGiven, files.given)
                group(M.projectFilesMade, files.made)
            }
        }
        .refreshable { _ = try? await store.page(projectId) }
        #if os(iOS)
        .fileViewer($viewing)
        #endif
        .alert(M.filesOpenFailed, isPresented: $openFailed) {}
        .accessibilityIdentifier("project.files")
    }

    @ViewBuilder
    private func group(_ title: String, _ files: [ProjectFiles.File]) -> some View {
        if !files.isEmpty {
            Section {
                ForEach(files) { file in
                    Button {
                        open(file)
                    } label: {
                        HStack(spacing: 12) {
                            FileTypeTile(name: file.name, mimeType: nil)
                            Text(file.name)
                                .foregroundStyle(Color.hmText)
                                .lineLimit(2)
                                .truncationMode(.middle)
                            Spacer(minLength: 0)
                            if opening == file.id { ProgressView() }
                        }
                        .contentShape(Rectangle())
                    }
                    .rowButton()
                    .accessibilityIdentifier("project.file")
                }
            } header: {
                Text(title).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func open(_ file: ProjectFiles.File) {
        guard opening == nil else { return }
        opening = file.id
        Task {
            defer { opening = nil }
            do {
                guard let found = try await store.shared.file(id: file.artifactId), found.canOpen else {
                    openFailed = true
                    return
                }
                #if os(iOS)
                viewing = viewerSession([found], opening: found, store: store.shared)
                #else
                _ = NSWorkspace.shared.open(try await store.shared.openCopy(found))
                #endif
            } catch {
                openFailed = true
            }
        }
    }
}
