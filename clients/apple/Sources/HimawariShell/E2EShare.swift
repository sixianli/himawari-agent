#if canImport(UIKit)
import Foundation
import HimawariCore
import HimawariDesign
import HimawariShare
import SwiftUI
import UIKit

enum E2EShare {
    static let nameVariable = "HIMAWARI_E2E_SHARE_NAME"
    static let requested = ProcessInfo.processInfo.environment[nameVariable].flatMap { $0.isEmpty ? nil : $0 }

    @MainActor
    static func screenshot(named name: String) async -> HandoverContent {
        let image = ImageRenderer(content: Icon(.photo, size: DesignTokens.Handover.previewHeight).foregroundStyle(Color.hmMuted)).uiImage
        return await .image(data: png(image), mimeType: "image/png", name: name)
    }

    @concurrent
    private static func png(_ image: UIImage?) async -> Data {
        image?.pngData() ?? Data()
    }
}

struct E2EShareSheet: ViewModifier {
    private struct Presented: Identifiable {
        let id = UUID()
        let model: HandoverSheetModel
    }

    @State private var presented: Presented?
    @State private var started = false

    func body(content: Content) -> some View {
        content
            .task {
                guard !started, let name = E2EShare.requested, let desk = HandoverExtension.desk() else { return }
                started = true
                let known = desk.knownLimits
                let asked = known == nil ? await desk.askLimits() : nil
                let screenshot = await E2EShare.screenshot(named: name)
                let sheet = HandoverSheetModel(entry: .share, contents: [screenshot], count: 1, limit: (known ?? asked)?.perMessage, desk: desk)
                sheet.onClose = { presented = nil }
                presented = Presented(model: sheet)
            }
            .sheet(item: $presented) { presented in
                HandoverSheet(model: presented.model)
            }
    }
}
#endif
