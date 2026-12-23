import HimawariCore
import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

struct FilesPage: View {
    @Bindable var store: OwnerFilesStore
    #if os(iOS)
    @State private var viewing: FileViewerSession?
    #endif
    @State private var opening: String?
    @State private var openFailed = false
    @State private var infoOf: OwnerFile?
    @State private var choosingFormatOf: OwnerFile?
    @State private var pdfFailedOriginal: URL?

    var body: some View {
        GroupedPage(M.filesTitle) {
            if !searching {
                Section {
                    Picker(M.filesTitle, selection: $store.section) {
                        ForEach(OwnerFile.Section.allCases) { section in
                            Text(M.fileSection(section)).tag(section)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                } footer: {
                    if store.section == .working {
                        Text(M.filesWorkingNote)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
            }
            listing
            if store.hasMore {
                Button {
                    Task { await store.loadMore() }
                } label: {
                    if store.loadingMore { ProgressView().frame(maxWidth: .infinity) } else { Text(M.filesLoadMore) }
                }
                .task { await store.loadMore() }
            }
        }
        .overlay {
            if store.files.isEmpty {
                switch store.phase {
                case .loading: ProgressView()
                case .failed: LoadFailedState(title: M.filesLoadFailed) { await store.load() }
                default: nothing
                }
            }
        }
        .searchable(text: $store.search, prompt: M.filesSearch)
        .refreshable { await store.load() }
        .task(id: store.query) {
            if searching { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            await store.load()
        }
        #if os(iOS)
        .fileViewer($viewing)
        #endif
        .alert(M.filesOpenFailed, isPresented: $openFailed) {}
        .documentPDFFailure($pdfFailedOriginal)
        .confirmationDialog(
            M.filesShare,
            isPresented: Binding(get: { choosingFormatOf != nil }, set: { if !$0 { choosingFormatOf = nil } }),
            titleVisibility: .hidden,
            presenting: choosingFormatOf
        ) { file in
            DocumentShareChoices(name: file.name, detailed: false) { share(file, as: $0) }
        } message: { _ in
            Text(DocumentShareText.pdfDetail)
        }
        .navigationDestination(item: $infoOf) { file in
            FileInfoPage(store: store, file: file)
        }
    }

    private var searching: Bool {
        if case .search = store.query { true } else { false }
    }

    @ViewBuilder
    private var nothing: some View {
        if searching {
            ContentUnavailableView.search(text: store.search)
        } else {
            EmptyState(title: M.filesEmpty(store.section), systemImage: store.section == .photos ? "photo.on.rectangle" : "folder", detail: M.filesEmptyDetail(store.section))
        }
    }

    @ViewBuilder
    private var listing: some View {
        if searching {
            if !store.files.isEmpty {
                Section {
                    ForEach(store.files) { file in
                        row(file, says: [M.fileKind(file), SystemDate.dayAndTime(file.createdAt), file.section == .working ? M.fileSection(.working) : nil])
                    }
                } header: {
                    header(M.filesFound(store.files.count))
                }
            }
        } else if store.section == .photos {
            ForEach(OwnerFileGroup.grouping(store.files, by: .month)) { month in
                Section {
                    ForEach(PhotoRow.rows(of: month.files)) { row in
                        photos(row, isLast: row.photos.last == month.files.last)
                    }
                } header: {
                    header(SystemDate.month(month.date))
                }
            }
        } else {
            ForEach(OwnerFileGroup.grouping(store.files, by: .day)) { day in
                Section {
                    ForEach(day.files) { file in
                        row(file, says: [M.fileKind(file), file.createdAt.formatted(date: .omitted, time: .shortened)])
                    }
                } header: {
                    header(SystemDate.day(day.date))
                }
            }
        }
    }

    private func header(_ text: String) -> some View {
        Text(text).foregroundStyle(Color.hmMuted)
    }

    private func photos(_ row: PhotoRow, isLast: Bool) -> some View {
        HStack(spacing: PageLayout.photoGap) {
            ForEach(row.photos) { photo in
                PictureButton {
                    show(photo)
                } label: {
                    OwnerFilePicture(store: store, file: photo)
                        .aspectRatio(1, contentMode: .fit)
                }
                .disabled(!photo.canOpen)
                .contextMenu { menu(photo) }
                .accessibilityLabel(M.photoSpoken(photo))
                .accessibilityIdentifier("files.photo")
            }
            ForEach(row.photos.count..<PhotoRow.across, id: \.self) { _ in
                Color.clear.aspectRatio(1, contentMode: .fit)
            }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: isLast ? 0 : PageLayout.photoGap, trailing: 0))
        .listRowSeparator(.hidden)
    }

    private func row(_ file: OwnerFile, says details: [String?]) -> some View {
        Button {
            show(file)
        } label: {
            HStack(spacing: 12) {
                if file.section == .working {
                    FileTypeTile(name: file.name, mimeType: file.mediaType)
                } else {
                    OwnerFilePicture(store: store, file: file)
                        .frame(width: PageLayout.fileThumbnail, height: PageLayout.fileThumbnail)
                        .clipShape(RoundedRectangle(cornerRadius: PageLayout.fileThumbnailRadius, style: .continuous))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.shownName)
                        .font(.body)
                        .foregroundStyle(file.canOpen ? Color.primary : Color.secondary)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    Text((details + [file.deleted ? M.filesDeleted : nil]).compactMap { $0 }.joined(separator: " · "))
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
                    if file.viewKind.sharesAsPDF { choosingFormatOf = file } else { share(file, as: .original) }
                } label: {
                    Label(M.filesShare, systemImage: "square.and.arrow.up")
                }
                .tint(.accentColor)
            }
        }
        .contextMenu { menu(file) }
        .accessibilityIdentifier("files.row")
    }

    @ViewBuilder
    private func menu(_ file: OwnerFile) -> some View {
        if file.canOpen {
            FileShareControl(file: file) { share(file, as: $0) } label: {
                Label(M.filesShare, systemImage: "square.and.arrow.up")
            }
        }
        Button(M.fileInfo, systemImage: "info.circle") { infoOf = file }
    }

    private func share(_ file: OwnerFile, as format: DocumentShareFormat) {
        open(file) { url in
            do {
                SystemShare.present([try await DocumentPDF.shareable(url, name: file.name, kind: file.viewKind, as: format)])
            } catch {
                pdfFailedOriginal = url
            }
        }
    }

    private func show(_ file: OwnerFile) {
        #if os(iOS)
        viewing = viewerSession(store.files, opening: file, store: store)
        #else
        open(file) { _ = NSWorkspace.shared.open($0) }
        #endif
    }

    private func open(_ file: OwnerFile, then show: @escaping @MainActor (URL) async -> Void) {
        guard file.canOpen, opening == nil else { return }
        opening = file.fileId
        Task {
            defer { opening = nil }
            do {
                await show(try await store.openCopy(file))
            } catch {
                openFailed = true
            }
        }
    }
}

struct PhotoRow: Identifiable, Equatable {
    static let across = 3

    let photos: [OwnerFile]
    var id: String { photos.first?.fileId ?? "" }

    static func rows(of photos: [OwnerFile]) -> [PhotoRow] {
        stride(from: 0, to: photos.count, by: across).map { PhotoRow(photos: Array(photos[$0..<min($0 + across, photos.count)])) }
    }
}

#if os(iOS)
@MainActor
func viewerSession(_ files: [OwnerFile], opening file: OwnerFile, store: OwnerFilesStore) -> FileViewerSession {
    let items = files.map { makeViewerItem($0, store: store, versions: true) }
    return FileViewerSession(items: items, startIndex: items.firstIndex { $0.id == file.fileId } ?? 0)
}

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
    let showInfo: @MainActor @Sendable () -> AnyView = { AnyView(FileInfoPage(store: store, file: member)) }
    return FileViewerItem(
        id: member.fileId,
        name: member.name,
        title: member.title,
        mediaType: member.mediaType,
        sizeBytes: member.sizeBytes,
        ownerKind: member.kind,
        deleted: !member.canOpen,
        version: member.version,
        loadVersions: loadVersions,
        info: versions ? showInfo : nil,
        load: load
    )
}
#endif
