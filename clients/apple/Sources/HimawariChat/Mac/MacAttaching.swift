#if os(macOS)
import AppKit
import HimawariCore
import HimawariDesign
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct MacAttaching: ViewModifier {
    let limits: AttachmentLimits?
    @Binding var source: AttachOrigin?
    @Binding var dropping: Bool
    let room: Int
    let add: ([ChatAttachment]) -> Void
    let failed: (AttachFailure) -> Void
    @State private var photos: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        if let limits {
            content
                .fileImporter(isPresented: shows(.files), allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                    switch result {
                    case .success(let urls): bring(urls.map(Incoming.file), limits: limits)
                    case .failure: failed(.unreadable)
                    }
                }
                .photosPicker(isPresented: shows(.photos), selection: $photos, maxSelectionCount: max(1, room), matching: .images)
                .onChange(of: photos) { _, items in
                    guard !items.isEmpty else { return }
                    photos = []
                    bring(items.map(Incoming.photo), limits: limits)
                }
                .onDrop(of: [.fileURL, .image], isTargeted: $dropping) { providers in
                    let incoming = providers.compactMap(Incoming.init)
                    guard !incoming.isEmpty else { return false }
                    bring(incoming, limits: limits)
                    return true
                }
                .overlay {
                    if dropping { DropFrame() }
                }
                .background {
                    PasteWatch { bring($0, limits: limits) }
                }
        } else {
            content
        }
    }

    private func shows(_ wanted: AttachOrigin) -> Binding<Bool> {
        Binding(get: { source == wanted }, set: { if !$0, source == wanted { source = nil } })
    }

    private func bring(_ incoming: [Incoming], limits: AttachmentLimits) {
        if room < incoming.count { failed(.problem(.tooMany(limit: limits.perMessage))) }
        Task {
            var read: [ChatAttachment] = []
            var failure: AttachFailure?
            for item in incoming.prefix(room) {
                do {
                    read.append(try await item.attachment(limits: limits))
                } catch let problem as AttachFailure {
                    failure = problem
                } catch {
                    failure = .unreadable
                }
            }
            if !read.isEmpty { add(read) }
            if let failure { failed(failure) }
        }
    }
}

enum Incoming {
    case file(URL)
    case photo(PhotosPickerItem)
    case picture(Data)
    case dropped(NSItemProvider)

    init?(_ provider: NSItemProvider) {
        guard provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else { return nil }
        self = .dropped(provider)
    }

    @MainActor
    static func pasted(_ board: NSPasteboard) -> [Incoming] {
        let files = (board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        if !files.isEmpty { return files.map(Incoming.file) }
        guard board.string(forType: .string) == nil else { return [] }
        let picture = board.data(forType: .png) ?? board.data(forType: .tiff)
        return picture.map { [.picture($0)] } ?? []
    }

    @MainActor
    func attachment(limits: AttachmentLimits) async throws -> ChatAttachment {
        switch self {
        case .file(let url):
            return try await AttachReader.file(at: url, limits: limits)
        case .photo(let item):
            guard let data = try await item.loadTransferable(type: Data.self) else { throw AttachFailure.unreadable }
            return try await picture(data, limits: limits)
        case .picture(let data):
            return try await picture(data, limits: limits)
        case .dropped(let provider):
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier), let url = await Self.url(provider) {
                return try await AttachReader.file(at: url, limits: limits)
            }
            guard let data = await Self.data(provider) else { throw AttachFailure.unreadable }
            return try await picture(data, limits: limits)
        }
    }

    @MainActor
    private func picture(_ data: Data, limits: AttachmentLimits) async throws -> ChatAttachment {
        guard limits.imageCharacters > 0 else { throw AttachFailure.imagesUnsupported }
        guard let attachment = await AttachReader.image(data: data, name: L.text("attach.photos")) else { throw AttachFailure.unreadable }
        return attachment
    }

    @MainActor
    private static func url(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) }
        }
    }

    @MainActor
    private static func data(_ provider: NSItemProvider) async -> Data? {
        await withCheckedContinuation { continuation in
            _ = provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in continuation.resume(returning: data) }
        }
    }
}

private struct DropFrame: View {
    var body: some View {
        RoundedRectangle(cornerRadius: DesignTokens.Mac.dropRadius, style: .continuous)
            .strokeBorder(Color.hmMuted, style: StrokeStyle(lineWidth: DesignTokens.IconSize.stroke, dash: [DesignTokens.Mac.dropInset]))
            .background(Color.hmFill.opacity(DesignTokens.Options.staleOpacity), in: .rect(cornerRadius: DesignTokens.Mac.dropRadius, style: .continuous))
            .overlay {
                Text(L.text("attach.drop"))
                    .hmType(DesignTokens.TypeScale.macToolbarTitle)
                    .foregroundStyle(Color.hmText)
            }
            .padding(DesignTokens.Mac.dropInset)
            .allowsHitTesting(false)
            .accessibilityIdentifier("chat.drop")
    }
}

private struct PasteWatch: NSViewRepresentable {
    let pasted: @MainActor ([Incoming]) -> Void

    func makeNSView(context: Context) -> PasteWatchView { PasteWatchView() }

    func updateNSView(_ view: PasteWatchView, context: Context) {
        view.pasted = pasted
    }

    static func dismantleNSView(_ view: PasteWatchView, coordinator: ()) {
        view.stop()
    }
}

@MainActor
final class PasteWatchView: NSView {
    var pasted: @MainActor ([Incoming]) -> Void = { _ in }
    private var monitor: Any?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stop()
        guard window != nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self, event.window === window, Self.isPaste(event) else { return event }
            let incoming = Incoming.pasted(.general)
            guard !incoming.isEmpty else { return event }
            pasted(incoming)
            return nil
        }
    }

    func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    static func isPaste(_ event: NSEvent) -> Bool {
        event.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting(.capsLock) == .command
            && event.charactersIgnoringModifiers?.lowercased() == "v"
    }
}
#endif
