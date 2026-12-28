#if DEBUG && os(iOS)
import HimawariCore
import HimawariSenses
import Photos
import SwiftUI
import UIKit

struct E2EPhotoSaves: ViewModifier {
    static let countVariable = "HIMAWARI_E2E_PHOTO_SAVES"
    static let identifier = "e2e.photo-saves"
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
        guard !started, let count = Self.requested, let senses = model.senses else { return }
        started = true
        while model.configuration == nil { try? await Task.sleep(for: .milliseconds(200)) }
        await senses.turnOn(.photos)
        guard senses.state(.photos) == .on else {
            progress = "not on: \(senses.notice ?? String(describing: senses.state(.photos)))"
            return
        }
        for saved in 1...count {
            try? await Task.sleep(for: .seconds(1))
            do {
                try await Self.save(Self.picture())
            } catch {
                progress = "not saved: \(error)"
                return
            }
            progress = "saved \(saved)"
        }
        while !Task.isCancelled {
            await senses.loadDay(.photos)
            if case let .loaded(day) = senses.days[.photos] { progress = "saved \(count) recorded \(day.total)" }
            try? await Task.sleep(for: .seconds(1))
        }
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
