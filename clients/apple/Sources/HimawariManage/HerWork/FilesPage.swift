import HimawariCore
import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

struct SharedFile: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

struct FilesPage: View {
    @Bindable var store: OwnerFilesStore
    #if os(iOS)
    @State private var viewing: FileViewerSession?
    #endif
    @State private var sharing: SharedFile?
    @State private var opening: String?
    @State private var openFailed = false
    @State private var versionsOf: OwnerFile?

    var body: some View {
        List {
            ForEach(store.files) { file in
                row(file)
            }
            if store.hasMore {
                Button {
                    Task { await store.loadMore() }
                } label: {
                    if store.loadingMore { ProgressView().frame(maxWidth: .infinity) } else { Text(M.filesLoadMore) }
                }
                .task { await store.loadMore() }
            }
        }
        .listStyle(.plain)
        .overlay {
            if store.files.isEmpty {
                switch store.phase {
                case .loading: ProgressView()
                case .failed: ContentUnavailableView(M.filesLoadFailed, systemImage: "exclamationmark.triangle")
                default:
                    if store.search.trimmingCharacters(in: .whitespaces).isEmpty {
                        ContentUnavailableView(M.filesEmpty, systemImage: "folder", description: Text(M.filesEmptyDetail))
                    } else {
                        ContentUnavailableView.search(text: store.search)
                    }
                }
            }
        }
        .navigationTitle(M.filesTitle)
        .searchable(text: $store.search, prompt: M.filesSearch)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Picker(M.filesFilter, selection: $store.filter) {
                        ForEach(OwnerFileFilter.choices) { filter in
                            Text(M.fileFilter(filter)).tag(filter)
                        }
                    }
                } label: {
                    Label(M.filesFilter, systemImage: store.filter == .all ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                }
            }
        }
        .refreshable { await store.load() }
        .task(id: QueryKey(filter: store.filter, search: store.search)) {
            if !store.search.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await store.load()
        }
        #if os(iOS)
        .fileViewer($viewing)
        .sheet(item: $sharing) { file in
            ActivitySheet(items: [file.url])
                .presentationDetents([.medium, .large])
        }
        #endif
        .alert(M.filesOpenFailed, isPresented: $openFailed) {}
        .navigationDestination(item: $versionsOf) { file in
            FileVersionsPage(store: store, file: file)
        }
    }

    private struct QueryKey: Equatable {
        let filter: OwnerFileFilter
        let search: String
    }

    private func row(_ file: OwnerFile) -> some View {
        Button {
            show(file)
        } label: {
            HStack(spacing: 12) {
                FileTypeTile(name: file.name, mimeType: file.mediaType)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name)
                        .font(.body)
                        .foregroundStyle(file.canOpen ? Color.primary : Color.secondary)
                        .lineLimit(2)
                    Text(file.deleted ? M.filesDeleted : M.filesSubtitle(file.createdAt, version: file.version))
                        .font(.subheadline)
                        .foregroundStyle(Color.hmMuted)
                }
                Spacer(minLength: 0)
                if opening == file.fileId { ProgressView() }
            }
            .contentShape(Rectangle())
        }
        .disabled(!file.canOpen)
        .swipeActions(edge: .trailing) {
            if file.canOpen {
                Button {
                    open(file) { sharing = SharedFile(url: $0) }
                } label: {
                    Label(M.filesShare, systemImage: "square.and.arrow.up")
                }
                .tint(.accentColor)
            }
        }
        .contextMenu {
            if file.canOpen {
                Button(M.filesShare, systemImage: "square.and.arrow.up") {
                    open(file) { sharing = SharedFile(url: $0) }
                }
            }
            if file.version > 1 {
                Button(M.fileVersionsAndChanges, systemImage: "plus.forwardslash.minus") {
                    versionsOf = file
                }
            }
        }
    }

    private func show(_ file: OwnerFile) {
        #if os(iOS)
        let items = store.files.map { [store] member in makeViewerItem(member, store: store, versions: true) }
        viewing = FileViewerSession(items: items, startIndex: items.firstIndex { $0.id == file.fileId } ?? 0)
        #else
        open(file) { NSWorkspace.shared.open($0) }
        #endif
    }

    private func open(_ file: OwnerFile, then show: @escaping (URL) -> Void) {
        guard file.canOpen, opening == nil else { return }
        opening = file.fileId
        Task {
            defer { opening = nil }
            do {
                show(try await store.localCopy(file))
            } catch {
                openFailed = true
            }
        }
    }
}

#if os(iOS)
@MainActor
private func makeViewerItem(_ member: OwnerFile, store: OwnerFilesStore, versions: Bool) -> FileViewerItem {
    let loadVersions: (@MainActor @Sendable () async throws -> [FileViewerVersion])?
    if versions {
        loadVersions = {
            let lineage = try await store.versions(of: member)
            var result: [FileViewerVersion] = []
            for older in lineage {
                let item = makeViewerItem(older, store: store, versions: false)
                result.append(FileViewerVersion(number: older.version, date: older.createdAt, item: item))
            }
            return result
        }
    } else {
        loadVersions = nil
    }
    let load: @MainActor @Sendable () async throws -> URL = {
        try await store.openCopy(member)
    }
    let changes: (@MainActor @Sendable () -> AnyView)?
    if versions, member.version > 1 {
        changes = { AnyView(FileVersionsPage(store: store, file: member)) }
    } else {
        changes = nil
    }
    return FileViewerItem(
        id: member.fileId,
        name: member.name,
        mediaType: member.mediaType,
        sizeBytes: member.sizeBytes,
        ownerKind: member.kind,
        deleted: !member.canOpen,
        version: member.version,
        loadVersions: loadVersions,
        changes: changes,
        load: load
    )
}
#endif

#if os(iOS)
struct ActivitySheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif
