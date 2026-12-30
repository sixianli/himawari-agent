#if os(macOS)
import HimawariCore
import HimawariDesign
import QuickLook
import SwiftUI

struct MacFilesPage: View {
    @Bindable var store: OwnerFilesStore
    @State private var selection: String?
    @State private var busy = false
    @State private var openFailed = false
    @State private var saveFailed = false
    @State private var versionsOf: OwnerFile?
    @State private var pdfFailedOriginal: URL?
    @State private var previewing: URL?
    @Environment(\.findsFileInChat) private var findsInChat

    private var searching: Bool {
        if case .search = store.query { true } else { false }
    }

    var body: some View {
        Group {
            if store.section != .photos || searching || store.files.isEmpty {
                listed
            } else if let versionsOf {
                versions(of: versionsOf)
            } else {
                photos
            }
        }
        .toolbar {
            ToolbarItem(placement: .principal) {
                Picker(M.filesTitle, selection: $store.section) {
                    ForEach(OwnerFile.Section.allCases) { section in
                        Text(M.fileSection(section)).tag(section)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .disabled(searching)
            }
        }
        .searchable(text: $store.search, placement: .toolbar, prompt: M.filesSearch)
        .task(id: store.query) {
            if searching { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await store.load()
        }
        .onChange(of: selection) { versionsOf = nil }
        .onChange(of: store.section) { versionsOf = nil }
        .documentPDFFailure($pdfFailedOriginal)
        .alert(M.filesOpenFailed, isPresented: $openFailed) {}
        .alert(M.filesSaveFailed, isPresented: $saveFailed) {}
    }

    private var listed: some View {
        ListAndDetail(store.files.map(\.fileId), selection: $selection) {
            ForEach(OwnerFileGroup.grouping(store.files, by: .day)) { group in
                Section {
                    ForEach(group.files) { file in
                        ListedRow(file.fileId) { label(file) }
                            .contextMenu { buttons(file) }
                            .onDrag { dragged(file) }
                    }
                } header: {
                    ListedHeader(SystemDate.day(group.date))
                }
            }
            more
        } detail: { id in
            if let versionsOf, versionsOf.fileId == id {
                versions(of: versionsOf)
            } else if let file = store.files.first(where: { $0.fileId == id }) {
                detail(file)
            }
        } nothing: {
            nothing
        }
    }

    private func versions(of file: OwnerFile) -> some View {
        PaneStack(close: { versionsOf = nil }) { FileVersionsPage(store: store, file: file) }
    }

    private var photos: some View {
        PictureGrid(OwnerFileGroup.grouping(store.files, by: .month)) { SystemDate.month($0.date) } cells: { month in
            ForEach(month.files) { photo in
                PictureButton {
                    withCopy(photo) { previewing = $0 }
                } label: {
                    OwnerFilePicture(store: store, file: photo)
                        .aspectRatio(1, contentMode: .fit)
                }
                .disabled(!photo.canOpen)
                .contextMenu { buttons(photo) }
                .onDrag { dragged(photo) }
                .accessibilityLabel(M.photoSpoken(photo))
                .accessibilityIdentifier("files.photo")
            }
        } footer: {
            more
        }
        .quickLookPreview($previewing)
    }

    @ViewBuilder
    private var more: some View {
        if store.hasMore {
            ProgressView()
                .controlSize(.small)
                .frame(maxWidth: .infinity)
                .task(id: store.files.count) { await store.loadMore() }
        }
    }

    @ViewBuilder
    private var nothing: some View {
        switch store.phase {
        case .loading: LoadingState()
        case .failed: LoadFailedState(title: M.filesLoadFailed) { await store.load() }
        default:
            if searching {
                ContentUnavailableView.search(text: store.search)
            } else {
                EmptyState(title: M.filesEmpty(store.section), systemImage: store.section == .photos ? "photo.on.rectangle" : "folder", detail: M.filesEmptyDetail(store.section))
            }
        }
    }

    private func label(_ file: OwnerFile) -> some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            Group {
                if file.section == .working {
                    FileTypeTile(name: file.name, mimeType: file.mediaType)
                } else {
                    OwnerFilePicture(store: store, file: file)
                }
            }
            .frame(width: DesignTokens.Mac.listThumbnail, height: DesignTokens.Mac.listThumbnail)
            .background(Color.hmFill)
            .clipShape(.rect(cornerRadius: DesignTokens.Chat.fileTileRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: DesignTokens.Chat.fileTileRadius, style: .continuous).strokeBorder(Color.hmSeparator)
            }
            ListedTitle(
                file.shownName,
                detail: [M.fileKind(file), file.version > 1 ? M.fileVersion(file.version) : nil, file.deleted ? M.filesDeleted : nil].compactMap { $0 }.joined(separator: " · "),
                lines: 1
            )
        }
    }

    private func detail(_ file: OwnerFile) -> some View {
        DetailPane(file.shownName, note: [file.name, M.fileVersion(file.version)].joined(separator: " · ")) {
            OwnerFilePicture(store: store, file: file, size: CGSize(width: DesignTokens.Mac.detailMaxWidth, height: DesignTokens.Mac.detailPreview))
                .frame(height: DesignTokens.Mac.detailPreview)
                .clipShape(.rect(cornerRadius: DesignTokens.Mac.detailPreviewRadius, style: .continuous))
                .onTapGesture(count: 2) { open(file) }
                .onDrag { dragged(file) }
                .accessibilityHidden(true)
            DetailRows {
                DetailRow(M.fileMaker, M.fileMaker(file.origin))
                DetailRow(M.fileUpdated, SystemDate.dayAndTime(file.createdAt))
                if store.section == .working, !searching {
                    DetailRow(M.fileSection(.working), M.filesWorkingNote)
                }
            }
            DetailButtons { buttons(file) }
        }
    }

    @ViewBuilder
    private func buttons(_ file: OwnerFile) -> some View {
        if file.canOpen {
            Button(M.fileOpen) { open(file) }
                .disabled(busy)
                .accessibilityIdentifier("file.open")
            Button(M.fileSaveTo) { save(file) }
                .disabled(busy)
                .accessibilityIdentifier("file.save")
        }
        if let show = findsInChat?(file) {
            Button(M.filesShowInChat, action: show)
        }
        if file.version > 1 {
            Button(M.fileVersionsAndChanges) { showVersions(of: file) }
        }
        if file.canOpen {
            FileShareControl(file: file) { share(file, as: $0) } label: {
                Text(M.filesShare)
            }
            .disabled(busy)
        }
    }

    private func showVersions(of file: OwnerFile) {
        selection = file.fileId
        Task { versionsOf = file }
    }

    private func open(_ file: OwnerFile) {
        withCopy(file) { MacFiles.open($0) }
    }

    private func save(_ file: OwnerFile) {
        withCopy(file) { url in
            do { try MacFiles.save(url, named: file.name) } catch { saveFailed = true }
        }
    }

    private func share(_ file: OwnerFile, as format: DocumentShareFormat) {
        withCopy(file) { url in
            do {
                SystemShare.present([try await DocumentPDF.shareable(url, name: file.name, kind: file.viewKind, as: format)])
            } catch {
                pdfFailedOriginal = url
            }
        }
    }

    private func dragged(_ file: OwnerFile) -> NSItemProvider {
        let store = store
        guard file.canOpen else { return NSItemProvider() }
        return MacFiles.dragged(named: file.name) { try await store.openCopy(file) }
    }

    private func withCopy(_ file: OwnerFile, then use: @escaping @MainActor (URL) async -> Void) {
        guard file.canOpen, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                await use(try await store.openCopy(file))
            } catch {
                openFailed = true
            }
        }
    }
}
#endif
