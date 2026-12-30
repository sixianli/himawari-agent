import HimawariCore
import SwiftUI

public struct FileViewerVersion: Identifiable, Sendable {
    public let number: Int
    public let date: Date
    public let item: FileViewerItem
    public var id: String { item.id }

    public init(number: Int, date: Date, item: FileViewerItem) {
        self.number = number
        self.date = date
        self.item = item
    }
}

public struct FileViewerItem: Identifiable, Sendable {
    public let id: String
    public let version: Int?
    public let loadVersions: (@MainActor @Sendable () async throws -> [FileViewerVersion])?
    public let info: (@MainActor @Sendable () -> AnyView)?
    public let changes: (@MainActor @Sendable () -> AnyView)?
    public let name: String
    public let title: String
    public let sizeBytes: Int?
    public let kind: FileViewKind
    public let deleted: Bool
    public let load: @MainActor @Sendable () async throws -> URL

    public init(
        id: String,
        name: String,
        title: String? = nil,
        mediaType: String,
        sizeBytes: Int?,
        ownerKind: OwnerFile.Kind? = nil,
        deleted: Bool = false,
        version: Int? = nil,
        loadVersions: (@MainActor @Sendable () async throws -> [FileViewerVersion])? = nil,
        info: (@MainActor @Sendable () -> AnyView)? = nil,
        changes: (@MainActor @Sendable () -> AnyView)? = nil,
        load: @escaping @MainActor @Sendable () async throws -> URL
    ) {
        self.id = id
        self.name = name
        self.title = title ?? name
        self.sizeBytes = sizeBytes
        self.kind = FileViewKind.classify(name: name, mediaType: mediaType, ownerKind: ownerKind)
        self.deleted = deleted
        self.version = version
        self.loadVersions = loadVersions
        self.info = info
        self.changes = changes
        self.load = load
    }

    public var typeLabel: String {
        let ext = (name as NSString).pathExtension
        return ext.isEmpty ? "" : ext.uppercased()
    }

    public var subtitle: String {
        var parts: [String] = []
        if !typeLabel.isEmpty { parts.append(typeLabel) }
        if let version, version > 1 { parts.append(FileViewerText.format("versionNumber", version)) }
        if let sizeBytes { parts.append(ByteCountFormatter.string(fromByteCount: Int64(sizeBytes), countStyle: .file)) }
        return parts.joined(separator: " · ")
    }
}

public struct FileViewerSession: Identifiable {
    public let id = UUID()
    public let items: [FileViewerItem]
    public let startIndex: Int

    public init(items: [FileViewerItem], startIndex: Int = 0) {
        self.items = items
        self.startIndex = items.indices.contains(startIndex) ? startIndex : 0
    }
}

enum FileViewerText {
    static func text(_ key: String) -> String {
        Bundle.module.localizedString(forKey: "fileViewer.\(key)", value: nil, table: nil)
    }

    static func format(_ key: String, _ arguments: CVarArg...) -> String {
        String(format: text(key), locale: Locale.current, arguments: arguments)
    }

    static func size(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }
}

extension EnvironmentValues {
    @Entry public var fileViewerMarkdown: (@MainActor (_ source: String) -> AnyView)? = nil
}

@MainActor
final class FileFindHandle {
    private var actions: [String: () -> Void] = [:]

    func register(_ id: String, _ action: @escaping () -> Void) {
        actions[id] = action
    }

    func present(_ id: String) {
        actions[id]?()
    }
}

#if os(iOS)
import UIKit

@MainActor
final class OpenInHandle {
    weak var anchor: UIView?
    private var controller: UIDocumentInteractionController?

    func present(_ url: URL) {
        guard let anchor else { return }
        let opener = UIDocumentInteractionController(url: url)
        controller = opener
        let rect = CGRect(x: anchor.bounds.midX, y: anchor.bounds.maxY, width: 1, height: 1)
        if !opener.presentOpenInMenu(from: rect, in: anchor, animated: true) { controller = nil }
    }
}

@MainActor
func presentFind(_ interaction: UIFindInteraction?) {
    interaction?.presentFindNavigator(showingReplace: false)
}

struct OpenInAnchor: UIViewRepresentable {
    let handle: OpenInHandle

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        handle.anchor = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        handle.anchor = view
    }
}
#endif
