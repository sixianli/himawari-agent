#if DEBUG && os(iOS)
import HimawariCore
import HimawariSenses
import Photos
import SwiftUI
import UIKit

struct E2EPhotoSaves: ViewModifier {
    static let countVariable = "HIMAWARI_E2E_PHOTO_SAVES"
    static let identifier = "e2e.photo-saves"
    static let noticeChecks = 200
    static var requested: Int? { ProcessInfo.processInfo.environment[countVariable].flatMap(Int.init) }

    let model: AppModel
    @State private var started = false
    @State private var progress = ""

    func body(content: Content) -> some View {
        content
            .task { await run() }
            .background {
                if Self.requested != nil {
                    Color.clear
                        .frame(width: .zero, height: .zero)
                        .accessibilityElement()
                        .accessibilityIdentifier(Self.identifier)
                        .accessibilityValue(progress)
                }
            }
    }

    private func run() async {
        guard !started, let count = Self.requested else { return }
        started = true
        let store = MemoryLocalStore()
        let sink = SenseSink(
            queue: PerceptionQueue(store: store, transport: model.api),
            mirror: MirrorSync(store: store, transport: model.api),
            store: store,
            configuration: { nil }
        )
        let collector = PhotosCollector()
        progress = "asking for photos"
        let authorization = await collector.requestAuthorization()
        guard authorization == .allowed else {
            progress = "not allowed: \(authorization.rawValue)"
            return
        }
        collector.start(sink)
        var noticed = 0
        for saved in 1...count {
            let before = store.read(PhotosCollector.sinceName)
            do {
                try await Self.save(Self.picture())
            } catch {
                progress = "not saved: \(error)"
                return
            }
            progress = "saved \(saved) noticed \(noticed)"
            for _ in 0..<Self.noticeChecks where store.read(PhotosCollector.sinceName) == before {
                try? await Task.sleep(for: .milliseconds(100))
            }
            guard store.read(PhotosCollector.sinceName) != before else {
                progress = "not noticed: picture \(saved)"
                return
            }
            noticed += 1
            progress = "saved \(saved) noticed \(noticed)"
        }
        collector.stop()
    }

    private static func picture() -> UIImage {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let window = windows.first(where: \.isKeyWindow) ?? windows.first else { return UIImage() }
        return UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
    }

    private nonisolated static func save(_ image: UIImage) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.creationRequestForAsset(from: image).creationDate = Date()
        }
    }
}
#endif
