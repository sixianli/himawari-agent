import Foundation
#if os(iOS)
import UIKit
#endif

@MainActor
final class TranscriptHeights {
    struct Fit: Equatable {
        let width: CGFloat
        let textSize: String
        let boldText: Bool
    }

    private struct Entry {
        let model: ChatRowModel
        let fit: Fit
        let height: CGFloat
    }

    private var entries: [String: Entry] = [:]

    func height(of key: String, model: ChatRowModel, fit: Fit) -> CGFloat? {
        guard let entry = entries[key], entry.fit == fit, entry.model == model else { return nil }
        return entry.height
    }

    func remember(_ height: CGFloat, of key: String, model: ChatRowModel, fit: Fit) {
        guard Self.fixedByModel(model) else {
            entries[key] = nil
            return
        }
        entries[key] = Entry(model: model, fit: fit, height: height)
    }

    func forget(_ key: String) {
        entries[key] = nil
    }

    func removeAll() {
        entries.removeAll()
    }

    static func fixedByModel(_ model: ChatRowModel) -> Bool {
        switch model.row {
        case let .message(message):
            message.files.isEmpty && (message.options == nil || model.optionsAnswered)
        case .sent, .queued:
            true
        case let .process(_, line, _, since, _):
            if case .waiting = line { false } else { since == nil }
        case .streaming, .awaiting, .approvals, .browser, .caption:
            false
        }
    }
}

#if os(iOS)
extension TranscriptHeights.Fit {
    init(width: CGFloat, traits: UITraitCollection) {
        self.init(width: width, textSize: traits.preferredContentSizeCategory.rawValue, boldText: traits.legibilityWeight == .bold)
    }
}
#endif
