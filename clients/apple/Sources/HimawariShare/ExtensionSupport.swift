#if canImport(UIKit)
import HimawariCore
import HimawariDesign
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import UserNotifications

public struct UIKitImageFitter: ImageFitting {
    public static let qualities: [CGFloat] = [0.85, 0.7, 0.55, 0.4]
    public static let shrinkStep: CGFloat = 0.75

    public init() {}

    public func fit(_ data: Data, maxBytes: Int) -> (data: Data, mimeType: String)? {
        guard maxBytes > 0, var image = UIImage(data: data) else { return nil }
        while min(image.size.width, image.size.height) >= 1 {
            for quality in Self.qualities {
                if let encoded = image.jpegData(compressionQuality: quality), encoded.count <= maxBytes {
                    return (encoded, "image/jpeg")
                }
            }
            let size = CGSize(width: (image.size.width * Self.shrinkStep).rounded(.down), height: (image.size.height * Self.shrinkStep).rounded(.down))
            guard size.width >= 1, size.height >= 1 else { return nil }
            let format = UIGraphicsImageRendererFormat.default()
            format.scale = 1
            image = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        }
        return nil
    }
}

public struct SharedItems: Sendable {
    public let contents: [HandoverContent]
    public let count: Int
}

public enum SharedItemReader {
    public static func read(_ items: [NSExtensionItem], keepingAtMost limit: Int?) async -> SharedItems {
        let providers = items.flatMap { $0.attachments ?? [] }
        let caption = items.compactMap { $0.attributedContentText?.string }.first { !$0.isEmpty }
        if let page = await firstPage(providers) { return SharedItems(contents: [page], count: 1) }
        if let provider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) }),
           let url = await load(URL.self, from: provider, type: .url), !url.isFileURL {
            return SharedItems(contents: [.link(url: url.absoluteString, title: caption)], count: 1)
        }
        let things = providers.filter { isPicture($0) || isFile($0) }
        if !things.isEmpty {
            let kept = limit.map { Array(things.prefix($0)) } ?? things
            var contents: [HandoverContent] = []
            for provider in kept {
                if isPicture(provider), let image = await imageData(provider) {
                    contents.append(.image(data: image.data, mimeType: image.mimeType, name: provider.suggestedName))
                } else if let file = await file(provider) {
                    contents.append(file)
                }
            }
            return SharedItems(contents: contents, count: contents.count + things.count - kept.count)
        }
        if let provider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) }),
           let text = await load(String.self, from: provider, type: .plainText), !text.isEmpty {
            return SharedItems(contents: [.text(text)], count: 1)
        }
        if let caption { return SharedItems(contents: [.text(caption)], count: 1) }
        return SharedItems(contents: [], count: 0)
    }

    static func firstPage(_ providers: [NSItemProvider]) async -> HandoverContent? {
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier) {
            let fields: [String: String]? = await withCheckedContinuation { continuation in
                provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier, options: nil) { item, _ in
                    let results = (item as? NSDictionary)?[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any]
                    continuation.resume(returning: results?.compactMapValues { $0 as? String })
                }
            }
            if let fields, let page = HandoverContent.page(from: fields) { return page }
        }
        return nil
    }

    static func load<T: Sendable>(_ type: T.Type, from provider: NSItemProvider, type identifier: UTType) async -> T? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: identifier.identifier, options: nil) { item, _ in
                if let value = item as? T { continuation.resume(returning: value); return }
                if T.self == String.self, let data = item as? Data, let text = String(data: data, encoding: .utf8) {
                    continuation.resume(returning: text as? T); return
                }
                if T.self == URL.self, let text = item as? String { continuation.resume(returning: URL(string: text) as? T); return }
                continuation.resume(returning: nil)
            }
        }
    }

    static func isPicture(_ provider: NSItemProvider) -> Bool {
        provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
    }

    static func isFile(_ provider: NSItemProvider) -> Bool {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) { return true }
        let words: [UTType] = [.plainText, .url, .propertyList]
        return provider.hasItemConformingToTypeIdentifier(UTType.data.identifier)
            && !words.contains { provider.hasItemConformingToTypeIdentifier($0.identifier) }
    }

    static func file(_ provider: NSItemProvider) async -> HandoverContent? {
        let type = provider.registeredContentTypes.first { $0.conforms(to: .data) && !$0.conforms(to: .url) } ?? .data
        let loaded: HandoverContent? = await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                continuation.resume(returning: url.flatMap { try? HandoverContent.file(at: $0) })
            }
        }
        if let loaded { return loaded }
        guard let url = await load(URL.self, from: provider, type: .fileURL), url.isFileURL else { return nil }
        return copy(of: url)
    }

    private static func copy(of url: URL) -> HandoverContent? {
        let opened = url.startAccessingSecurityScopedResource()
        defer { if opened { url.stopAccessingSecurityScopedResource() } }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let own = folder.appendingPathComponent(url.lastPathComponent)
        guard
            (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil,
            (try? FileManager.default.copyItem(at: url, to: own)) != nil
        else { return nil }
        return try? HandoverContent.file(at: own)
    }

    static func imageData(_ provider: NSItemProvider) async -> (data: Data, mimeType: String)? {
        let types = provider.registeredContentTypes.filter { $0.conforms(to: .image) }
        let pick = types.first { $0.preferredMIMEType.map(HandoverImageTypes.accepted.contains) ?? false } ?? types.first
        guard let pick else { return nil }
        let data: Data? = await withCheckedContinuation { continuation in
            _ = provider.loadDataRepresentation(for: pick) { data, _ in continuation.resume(returning: data) }
        }
        guard let data else { return nil }
        if let mime = pick.preferredMIMEType, HandoverImageTypes.accepted.contains(mime) { return (data, mime) }
        guard let jpeg = UIImage(data: data)?.jpegData(compressionQuality: UIKitImageFitter.qualities[0]) else { return nil }
        return (jpeg, "image/jpeg")
    }
}

public enum HandoverImageTypes {
    public static let accepted: Set<String> = ["image/png", "image/jpeg", "image/webp", "image/gif"]
}

enum HandoverNotice {
    static func tell(_ shareId: String, _ outcome: HandoverOutcome) async {
        guard let reason = HandoverSheetPhase.finished(outcome).line else { return }
        let content = UNMutableNotificationContent()
        content.title = L.text("notice.title")
        content.body = reason
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "handover-\(shareId)", content: content, trigger: nil))
    }
}

@MainActor
public enum HandoverDelivery {
    private static let uploads = HandoverUploads(appGroup: SharedVault(bundle: .main).appGroup, runsInAnExtension: HandoverLanguage.runsInAnExtension)
    private static var resuming: Task<Void, Never>?

    static func post(_ vault: SharedVault, _ http: DeviceHTTPClient) -> HandoverPost? {
        guard let outbox = try? vault.handoverOutbox() else { return nil }
        let outlivesThisProcess = vault.sharesStorageWithApp || !HandoverLanguage.runsInAnExtension
        let post = HandoverPost(outbox: outbox, http: http, transport: outlivesThisProcess ? uploads : nil, refused: HandoverNotice.tell)
        uploads.tell(post.answered)
        return post
    }

    private static func post() -> HandoverPost? {
        let vault = SharedVault(bundle: .main)
        let http = DeviceHTTPClient()
        http.use(vault.activeCredentials())
        return post(vault, http)
    }

    public static func resume() {
        guard resuming == nil else { return }
        resuming = Task {
            defer { resuming = nil }
            guard let post = post() else { return }
            let waiting = post.outbox.pending()
            guard !waiting.isEmpty else { return }
            let uploads = uploads
            let underway = await uploads.underway(waiting)
            let stillWaiting = Set(post.outbox.pending().map(\.name))
            let notLeaving = waiting.filter { stillWaiting.contains($0.name) && !underway.leaving.contains($0.name) }
            await withTaskGroup(of: Void.self) { group in
                for part in notLeaving {
                    group.addTask {
                        if await post.sendNow(part) {
                            await uploads.cancel(part)
                        } else if !underway.handedToTheSystem.contains(part.name) {
                            try? await post.start(part)
                        }
                    }
                }
            }
        }
    }

    public static func woken(for identifier: String, finished: @escaping @MainActor @Sendable () -> Void) -> Bool {
        guard HandoverUploads.owns(identifier), post() != nil else { return false }
        uploads.woken(for: identifier, finished: finished)
        return true
    }
}

@MainActor
public enum HandoverExtension {
    public static func desk(bundle: Bundle = .main) -> HandoverDesk? {
        let vault = SharedVault(bundle: bundle)
        guard let credentials = vault.activeCredentials(), let store = try? vault.handoverStore() else { return nil }
        let http = DeviceHTTPClient()
        http.use(credentials)
        return HandoverDelivery.post(vault, http).map { HandoverDesk(store: store, api: DeviceAPI(http: http), post: $0, images: UIKitImageFitter()) }
    }

    public static func open(_ url: URL, from responder: UIResponder) {
        var current: UIResponder? = responder
        while let next = current {
            if let application = next as? UIApplication {
                application.open(url, options: [:], completionHandler: nil)
                return
            }
            current = next.next
        }
    }
}

open class HandoverHostController: UIViewController {
    private var model: HandoverSheetModel?

    open var entry: HandoverEntry { .share }

    override open func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        Task { await load() }
    }

    private func load() async {
        nonisolated(unsafe) let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        let desk = HandoverExtension.desk()
        let limit = await Self.limit(desk)
        let shared = await SharedItemReader.read(items, keepingAtMost: limit)
        let model = HandoverSheetModel(entry: entry, contents: shared.contents, count: shared.count, limit: limit, desk: desk)
        model.onClose = { [weak self] in self?.finish() }
        model.onOpen = { [weak self] url in
            guard let self else { return }
            HandoverExtension.open(url, from: self)
            finish()
        }
        self.model = model
        let host = UIHostingController(rootView: HandoverSheet(model: model).tint(Color.hmText).environment(\.serviceLogos, desk.map { ServiceLogos(api: $0.api) }))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
    }

    private static func limit(_ desk: HandoverDesk?) async -> Int? {
        guard let known = desk?.knownLimits else { return await desk?.askLimits()?.perMessage }
        Task { await desk?.askLimits() }
        return known.perMessage
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
}
#endif
