#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

public enum HandoverDemo {
    public enum Sheet: Sendable {
        case typing
        case tooMany
        case queued
        case entryOff
        case removed
        case unpaired
        case appLanguage
        case saidBefore
        case firstTimeOnASite
        case exportedChat
    }

    public enum Entry: Sendable {
        case safariGuide
        case safariOn
        case shareOn
    }

    @MainActor
    static func screenshot(_ index: Int) -> HandoverContent {
        .image(data: picture(index), mimeType: "image/png", name: "screenshot-\(index + 1).png")
    }

    static let pictureIcons: [IconName] = [.photo, .fileText, .world]

    @MainActor
    static func picture(_ index: Int) -> Data {
        #if canImport(UIKit)
        let renderer = ImageRenderer(content: Icon(pictureIcons[index % pictureIcons.count], size: DesignTokens.Handover.previewHeight).foregroundStyle(Color.hmMuted))
        return renderer.uiImage?.pngData() ?? Data()
        #else
        return Data()
        #endif
    }

    @MainActor
    public static func sheet(_ kind: Sheet) -> some View {
        let one = [screenshot(0)]
        let model: HandoverSheetModel = switch kind {
        case .typing: HandoverSheetModel(demo: .share, contents: one, request: "", phase: .editing)
        case .tooMany: HandoverSheetModel(demo: .share, contents: [screenshot(0), screenshot(1)], count: 3, limit: 2, request: "", phase: .editing)
        case .queued: HandoverSheetModel(demo: .share, contents: one, request: "", phase: .finished(.queued))
        case .entryOff: HandoverSheetModel(demo: .share, contents: one, request: "", phase: .finished(.entryOff(.share)))
        case .removed: HandoverSheetModel(demo: .share, contents: one, request: "", phase: .finished(.deviceRemoved))
        case .unpaired: HandoverSheetModel(demo: .share, contents: one, request: "", phase: .unpaired)
        case .appLanguage: languageModel(one)
        case .saidBefore: phraseModel("https://x.com/lena_sleep/status/1")
        case .firstTimeOnASite: phraseModel("https://example.com/notes")
        case .exportedChat: HandoverSheetModel(demo: .share, contents: [.file(id: "demo", name: "[LINE] 和小林的聊天.txt", bytes: 482_304)], request: "", phase: .editing)
        }
        return HandoverDemoBackdrop(model: model)
    }

    @MainActor
    static func phraseModel(_ url: String) -> HandoverSheetModel {
        let phrases = HandoverPhrases(store: MemoryLocalStore())
        let said = [("https://tabelog.com/tokyo", "帮我挑一家"), ("https://x.com/a/status/1", "收藏"), ("https://x.com/b/status/2", "翻译一下")]
        for (order, (site, request)) in said.enumerated() {
            let handover = Handover(entry: .share, contents: [.link(url: site, title: nil)], request: request, createdAt: Date(timeIntervalSince1970: 0))
            phrases.remember(handover, at: Date(timeIntervalSince1970: TimeInterval(order)))
        }
        let contents = [HandoverContent.link(url: url, title: "Dr. Lena @lena_sleep")]
        return HandoverSheetModel(demo: .share, contents: contents, phrases: phrases.recent(for: contents), request: "", phase: .editing)
    }

    @MainActor
    static func languageModel(_ contents: [HandoverContent]) -> HandoverSheetModel {
        let store = MemoryLocalStore()
        HandoverLanguage.write("en", to: store)
        HandoverLanguage.adopt(from: store)
        return HandoverSheetModel(demo: .share, contents: contents, request: "", phase: .editing)
    }

    @MainActor
    public static func entry(_ kind: Entry) -> some View {
        let store = MemoryLocalStore()
        let settings = HandoverSettings(shareOn: true, safariOn: true, safariUsedAt: kind == .safariGuide ? nil : Date(timeIntervalSince1970: 1_800_000_000))
        try? settings.save(to: store)
        let model = HandoverEntryModel(store: store)
        return NavigationStack {
            switch kind {
            case .safariGuide, .safariOn: SafariEntryView(model: model)
            case .shareOn: ShareEntryView(model: model)
            }
        }
    }
}

struct HandoverDemoBackdrop: View {
    let model: HandoverSheetModel

    var body: some View {
        Color.hmBackground
            .ignoresSafeArea()
            .sheet(isPresented: .constant(true)) {
                HandoverSheet(model: model)
                    .interactiveDismissDisabled()
            }
    }
}
#endif
