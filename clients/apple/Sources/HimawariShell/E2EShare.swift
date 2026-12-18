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
    static func screenshot(named name: String) -> HandoverContent {
        let image = ImageRenderer(content: Icon(.photo, size: DesignTokens.Handover.previewHeight).foregroundStyle(Color.hmMuted)).uiImage
        return .image(data: image?.pngData() ?? Data(), mimeType: "image/png", name: name)
    }
}

struct E2EShareSheet: ViewModifier {
    @State private var model: HandoverSheetModel?
    @State private var open = false

    func body(content: Content) -> some View {
        content
            .task {
                guard model == nil, let name = E2EShare.requested, let desk = HandoverExtension.desk() else { return }
                let limit = await desk.limits()?.perMessage
                let sheet = HandoverSheetModel(entry: .share, contents: [E2EShare.screenshot(named: name)], count: 1, limit: limit, desk: desk)
                sheet.onClose = { open = false }
                model = sheet
                open = true
            }
            .sheet(isPresented: $open) {
                if let model { HandoverSheet(model: model) }
            }
    }
}
#endif
