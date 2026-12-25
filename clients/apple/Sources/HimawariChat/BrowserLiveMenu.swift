import SwiftUI
#if canImport(UIKit)
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import HimawariCore
#elseif canImport(AppKit)
import AppKit
#endif

struct BrowserLiveMenu {
    struct Item {
        let title: String
        var group: String?
        var disabled = false
        var selected = false
        let chosen: @MainActor () -> Void
    }

    let items: [Item]
    let closed: @MainActor () -> Void

    static func groups(_ items: [Item]) -> [(title: String?, items: [Item])] {
        var groups: [(title: String?, items: [Item])] = []
        for item in items {
            if let last = groups.last, last.title == item.group {
                groups[groups.count - 1].items.append(item)
            } else {
                groups.append((item.group, [item]))
            }
        }
        return groups
    }
}

#if canImport(UIKit)
extension BrowserLiveMenu: UIViewRepresentable {
    func makeUIView(context: Context) -> BrowserLiveMenuButton {
        BrowserLiveMenuButton(self)
    }

    func updateUIView(_ view: BrowserLiveMenuButton, context: Context) {}

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: BrowserLiveMenuButton, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    static func dismantleUIView(_ view: BrowserLiveMenuButton, coordinator: ()) {
        view.contextMenuInteraction?.dismissMenu()
    }
}

final class BrowserLiveMenuButton: UIButton {
    private let closed: @MainActor () -> Void
    private var opened = false

    init(_ content: BrowserLiveMenu) {
        closed = content.closed
        super.init(frame: .zero)
        let groups = BrowserLiveMenu.groups(content.items).map { group in
            let actions = group.items.map { item in
                UIAction(
                    title: item.title,
                    attributes: item.disabled ? .disabled : [],
                    state: item.selected ? .on : .off
                ) { _ in item.chosen() }
            }
            return UIMenu(title: group.title ?? "", options: .displayInline, children: actions)
        }
        menu = groups.count == 1 && groups[0].title.isEmpty ? UIMenu(children: groups[0].children) : UIMenu(children: groups)
        preferredMenuElementOrder = .fixed
        showsMenuAsPrimaryAction = true
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) {
        fatalError()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil, !opened else { return }
        opened = true
        Task { [weak self] in self?.performPrimaryAction() }
    }

    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration, animator: (any UIContextMenuInteractionAnimating)?) {
        super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
        let closed = closed
        if let animator {
            animator.addCompletion { Task { @MainActor in closed() } }
        } else {
            Task { @MainActor in closed() }
        }
    }
}

struct BrowserLivePhotoLibrary: UIViewControllerRepresentable {
    let kinds: BrowserLiveFileKinds
    let multiple: Bool
    let picked: @MainActor ([NSItemProvider]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = multiple ? 0 : 1
        configuration.preferredAssetRepresentationMode = .compatible
        configuration.filter = .any(of: (kinds.images ? [PHPickerFilter.images] : []) + (kinds.movies ? [PHPickerFilter.videos] : []))
        let controller = PHPickerViewController(configuration: configuration)
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: PHPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(picked: picked) }

    @MainActor
    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        private let picked: @MainActor ([NSItemProvider]) -> Void

        init(picked: @escaping @MainActor ([NSItemProvider]) -> Void) {
            self.picked = picked
        }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picked(results.map(\.itemProvider))
        }
    }

    @MainActor
    static func read(_ provider: NSItemProvider, limit: Int) async -> Result<BrowserLiveFile, BrowserLiveFileFailure> {
        guard let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .image) || $0.conforms(to: .movie) }) else {
            return .failure(.unreadable)
        }
        let kept: URL? = await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, _ in
                continuation.resume(returning: url.flatMap(keep))
            }
        }
        guard let kept else { return .failure(.unreadable) }
        defer { try? FileManager.default.removeItem(at: kept.deletingLastPathComponent()) }
        return await BrowserLiveFileReader.read(kept, limit: limit)
    }

    private nonisolated static func keep(_ url: URL) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        let kept = folder.appending(path: url.lastPathComponent)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: url, to: kept)
            return kept
        } catch {
            try? FileManager.default.removeItem(at: folder)
            return nil
        }
    }
}
#elseif canImport(AppKit)
extension BrowserLiveMenu: NSViewRepresentable {
    func makeNSView(context: Context) -> BrowserLiveMenuAnchor {
        BrowserLiveMenuAnchor(self)
    }

    func updateNSView(_ view: BrowserLiveMenuAnchor, context: Context) {}

    static func dismantleNSView(_ view: BrowserLiveMenuAnchor, coordinator: ()) {
        view.menu?.cancelTracking()
    }
}

final class BrowserLiveMenuAnchor: NSView {
    private let content: BrowserLiveMenu
    private var opened = false

    init(_ content: BrowserLiveMenu) {
        self.content = content
        super.init(frame: .zero)
        let menu = NSMenu()
        menu.autoenablesItems = false
        for group in BrowserLiveMenu.groups(content.items) {
            if let title = group.title { menu.addItem(.sectionHeader(title: title)) }
            for item in group.items {
                let row = NSMenuItem(title: item.title, action: #selector(choose(_:)), keyEquivalent: "")
                row.target = self
                row.isEnabled = !item.disabled
                row.state = item.selected ? .on : .off
                row.representedObject = item.chosen
                menu.addItem(row)
            }
        }
        self.menu = menu
    }

    required init?(coder: NSCoder) {
        fatalError()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard window != nil, !opened else { return }
        opened = true
        Task { [weak self] in
            guard let self, let menu = self.menu else { return }
            if !menu.popUp(positioning: nil, at: .zero, in: self) { self.content.closed() }
        }
    }

    @objc private func choose(_ row: NSMenuItem) {
        (row.representedObject as? @MainActor () -> Void)?()
    }
}
#endif
