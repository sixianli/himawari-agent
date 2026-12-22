#if os(iOS)
import HimawariCore
import HimawariDesign
import Photos
import PhotosUI
import SwiftUI
import UIKit

private enum AttachSource {
    case library
    case camera
    case files
    case location
}

struct AttachSheet: View {
    let limits: AttachmentLimits
    let chosen: [ChatAttachment]
    var readsPhotoLibrary = true
    let add: ([ChatAttachment]) -> Void
    let remove: (String) -> Void
    let close: () -> Void
    @State private var cameraOpen = false
    @State private var libraryOpen = false
    @State private var filesOpen = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var reading: AttachSource?
    @State private var problem: AttachFailure?
    @State private var closesAfterProblem = false
    @State private var place = CurrentPlace()
    @State private var recent = RecentPhotos()
    @State private var loading: Set<String> = []
    @State private var dropped: Set<String> = []
    @Environment(\.openURL) private var openURL

    private var room: Int { max(0, limits.perMessage - chosen.count - loading.subtracting(dropped).count) }
    private var full: Bool { room == 0 }
    private var allowsImages: Bool { limits.imageCharacters > 0 }
    private var chosenIds: Set<String> { Set(chosen.map(\.id)) }
    private var pending: Int { chosen.count + loading.subtracting(dropped).count }

    var body: some View {
        NavigationStack {
            List {
                if allowsImages {
                    Section {
                        recentRow
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    } footer: {
                        if full { Text(L.format("attach.problem.tooMany", limits.perMessage)).foregroundStyle(Color.hmMuted) }
                    }
                }
                Section {
                    if allowsImages {
                        row(.library, .photo, L.text("attach.library")) { libraryOpen = true }
                            .accessibilityIdentifier("attach.library")
                        row(.camera, .camera, L.text("attach.camera")) { cameraOpen = true }
                    }
                    row(.files, .fileText, L.text("attach.files")) { filesOpen = true }
                    row(.location, .mapPin, L.text("attach.location"), action: locate)
                } footer: {
                    if full, !allowsImages { Text(L.format("attach.problem.tooMany", limits.perMessage)).foregroundStyle(Color.hmMuted) }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .himawariScreenBackground()
            .navigationTitle(L.text("attach.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L.text("common.close"), systemImage: "xmark", action: close)
                }
                if pending > 0 {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L.format("attach.done", pending), action: close)
                            .disabled(reading != nil || !loading.subtracting(dropped).isEmpty)
                            .accessibilityIdentifier("attach.done")
                    }
                }
            }
        }
        .task {
            if allowsImages, readsPhotoLibrary { await recent.start() }
        }
        .onDisappear { recent.stop() }
        .photosPicker(isPresented: $libraryOpen, selection: $photos, maxSelectionCount: max(1, room), matching: .images)
        .fullScreenCover(isPresented: $cameraOpen) {
            CameraPicker { image in
                cameraOpen = false
                let name = L.text("attach.camera")
                if let image {
                    bring(.camera, [image]) { image in
                        guard let attachment = await AttachReader.image(image, name: name) else { throw AttachFailure.unreadable }
                        return attachment
                    }
                }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $filesOpen, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case let .success(urls) = result else {
                say(.unreadable)
                return
            }
            bring(.files, Array(urls.prefix(max(1, room)))) { [limits] url in
                try await AttachReader.file(at: url, limits: limits)
            }
        }
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            let name = L.text("attach.photos")
            bring(.library, items) { item in
                guard let data = try await item.loadTransferable(type: Data.self),
                      let attachment = await AttachReader.image(data: data, name: name)
                else { throw AttachFailure.unreadable }
                return attachment
            }
        }
        .alert(problemTitle, isPresented: problemShown) {
            Button(L.text("common.ok"), role: .cancel) {
                if closesAfterProblem { close() }
            }
        } message: {
            if let problemDetail { Text(problemDetail) }
        }
    }

    private var problemShown: Binding<Bool> {
        Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })
    }

    private var problemTitle: String {
        guard let problem else { return "" }
        if case let .problem(cause) = problem, let title = ChatView.title(cause) { return title }
        return ChatView.describe(problem)
    }

    private var problemDetail: String? {
        guard case let .problem(cause)? = problem, ChatView.title(cause) != nil else { return nil }
        return ChatView.describe(cause)
    }

    private func bring<Item: Sendable>(_ source: AttachSource, _ items: [Item], read: @escaping @Sendable (Item) async throws -> ChatAttachment) {
        guard reading == nil, !items.isEmpty else { return }
        reading = source
        Task {
            let outcome = await AttachReads.all(items, read: read)
            reading = nil
            if !outcome.read.isEmpty { add(outcome.read) }
            guard let failure = outcome.failures.first else {
                close()
                return
            }
            say(failure as? AttachFailure ?? .unreadable, thenClose: !outcome.read.isEmpty)
        }
    }

    private func say(_ failure: AttachFailure, thenClose: Bool = false) {
        closesAfterProblem = thenClose
        problem = failure
    }

    private func row(_ source: AttachSource, _ icon: IconName, _ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Label {
                    Text(title).hmType(DesignTokens.TypeScale.body)
                } icon: {
                    Icon(icon, size: DesignTokens.Chat.attachRowIcon)
                }
                .foregroundStyle(Color.hmText)
                Spacer()
                if reading == source { ProgressView() }
            }
        }
        .disabled(full || reading != nil)
        .accessibilityValue(reading == source ? L.text("attach.reading") : "")
    }

    @ViewBuilder
    private var recentRow: some View {
        let height = DesignTokens.Chat.attachRecentHeight
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.attachRecentRadius, style: .continuous)
        switch recent.access {
        case .asking:
            ScrollView(.horizontal) {
                HStack(spacing: DesignTokens.Chat.attachTileGap) {
                    ForEach(0..<RecentPhotos.placeholders, id: \.self) { _ in
                        shape.fill(Color.hmFill).frame(width: height, height: height)
                    }
                }
            }
            .scrollIndicators(.hidden)
            .scrollDisabled(true)
            .accessibilityHidden(true)
        case .denied:
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                Text(L.text("attach.recent.denied"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                Button(L.text("attach.recent.settings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                .hmType(DesignTokens.TypeScale.caption)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DesignTokens.Size.cardPaddingX)
        case .full, .limited:
            ScrollView(.horizontal) {
                LazyHStack(spacing: DesignTokens.Chat.attachTileGap) {
                    ForEach(recent.assets, id: \.localIdentifier) { asset in
                        let id = RecentPhotos.id(of: asset)
                        let selected = chosenIds.contains(id) || (loading.contains(id) && !dropped.contains(id))
                        RecentPhotoTile(asset: asset, photos: recent, selected: selected, reading: loading.contains(id)) {
                            toggle(asset)
                        }
                        .disabled((full || reading != nil) && !selected)
                        .opacity(full && !selected ? DesignTokens.Options.staleOpacity : 1)
                    }
                    if recent.access == .limited {
                        Button(action: recent.chooseMore) {
                            VStack(spacing: DesignTokens.Size.rowGap) {
                                Icon(.plus, size: DesignTokens.Chat.attachRowIcon)
                                Text(L.text("attach.recent.more"))
                                    .hmType(DesignTokens.TypeScale.caption)
                                    .multilineTextAlignment(.center)
                            }
                            .foregroundStyle(Color.hmText)
                            .frame(width: height, height: height)
                            .background(Color.hmFill, in: shape)
                            .contentShape(shape)
                        }
                        .buttonStyle(.pressable)
                    }
                }
                .frame(height: height)
                .padding(.horizontal, DesignTokens.Size.cardPaddingX)
            }
            .scrollIndicators(.hidden)
        }
    }

    private func toggle(_ asset: PHAsset) {
        let id = RecentPhotos.id(of: asset)
        if chosenIds.contains(id) {
            remove(id)
            return
        }
        if loading.contains(id) {
            if dropped.contains(id) { dropped.remove(id) } else { dropped.insert(id) }
            return
        }
        guard !full else { return }
        loading.insert(id)
        Task {
            let attachment = await recent.attachment(for: asset, name: L.text("attach.photos"))
            let keep = !dropped.contains(id)
            loading.remove(id)
            dropped.remove(id)
            guard keep else { return }
            if let attachment {
                add([attachment])
            } else {
                say(.unreadable)
            }
        }
    }

    private func locate() {
        let name = L.text("attach.location")
        bring(.location, [place]) { try await $0.attachment(name: name) }
    }
}

private struct RecentPhotoTile: View {
    let asset: PHAsset
    let photos: RecentPhotos
    let selected: Bool
    let reading: Bool
    let toggle: () -> Void
    @State private var image: UIImage?
    @Environment(\.displayScale) private var scale

    var body: some View {
        let height = DesignTokens.Chat.attachRecentHeight
        let width = RecentPhotos.width(of: asset, height: height)
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.attachRecentRadius, style: .continuous)
        Button(action: toggle) {
            ZStack(alignment: .topTrailing) {
                Group {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else {
                        Color.hmFill
                    }
                }
                .frame(width: width, height: height)
                .clipShape(shape)
                if selected {
                    chosenMark
                        .frame(width: DesignTokens.Chat.attachRecentCheck, height: DesignTokens.Chat.attachRecentCheck)
                        .background(Color.hmText, in: Circle())
                        .padding(DesignTokens.Chat.listMarkerGap)
                }
            }
            .contentShape(shape)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text(L.text("attach.recent.photo")))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .task(id: asset.localIdentifier) {
            image = await photos.thumbnail(for: asset, height: height, scale: scale)
        }
    }

    @ViewBuilder
    private var chosenMark: some View {
        if reading {
            ProgressView().controlSize(.small).tint(Color.hmOnText)
        } else {
            Icon(.check, size: DesignTokens.Chat.attachRowIcon).foregroundStyle(Color.hmOnText)
        }
    }
}

struct AttachmentChips: View {
    let attachments: [ChatAttachment]
    let remove: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: DesignTokens.Chat.attachTileGap) {
                ForEach(attachments) { attachment in
                    HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                        preview(attachment)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(attachment.name)
                                .hmType(DesignTokens.TypeScale.caption)
                                .lineLimit(1)
                            if let file = attachment.file {
                                Text(ChatFileSize.text(file.count))
                                    .hmType(DesignTokens.TypeScale.caption)
                                    .foregroundStyle(Color.hmMuted)
                            }
                        }
                        Button { remove(attachment.id) } label: {
                            Icon(.x, size: DesignTokens.Chat.attachRowIcon)
                                .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                        }
                        .buttonStyle(.pressable)
                        .accessibilityLabel(Text(L.format("attach.remove", attachment.name)))
                    }
                    .foregroundStyle(Color.hmText)
                    .padding(.horizontal, DesignTokens.Chat.listMarkerGap)
                    .frame(minHeight: DesignTokens.Chat.attachRowTile + DesignTokens.Chat.listMarkerGap)
                    .glassEffect(.regular, in: Capsule())
                }
            }
            .padding(.horizontal, DesignTokens.Size.composerInsetX)
        }
        .scrollIndicators(.hidden)
    }

    @ViewBuilder
    private func preview(_ attachment: ChatAttachment) -> some View {
        if case let .image(data, _, _) = attachment.content, let image = UIImage(data: data) {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: DesignTokens.Chat.attachRowTile, height: DesignTokens.Chat.attachRowTile)
                .clipShape(Circle())
        } else {
            Icon(attachment.place != nil ? .mapPin : FileType.icon(forName: attachment.name), size: DesignTokens.Chat.attachRowIcon)
        }
    }
}
#endif
