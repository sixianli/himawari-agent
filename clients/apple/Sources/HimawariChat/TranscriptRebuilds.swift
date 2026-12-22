#if DEBUG
import Foundation
import SwiftUI

@MainActor
enum TranscriptRebuilds {
    static let shown = UserDefaults.standard.bool(forKey: "himawari.chat.countRebuilds")
    static let identifier = "chat.rebuilds"
    static let refreshSeconds = 0.5
    static var count = 0
}

struct TranscriptRebuildProbe: View {
    var body: some View {
        if TranscriptRebuilds.shown {
            TimelineView(.periodic(from: .now, by: TranscriptRebuilds.refreshSeconds)) { _ in
                Color.clear
                    .frame(width: .zero, height: .zero)
                    .accessibilityElement()
                    .accessibilityIdentifier(TranscriptRebuilds.identifier)
                    .accessibilityValue(String(TranscriptRebuilds.count))
            }
        }
    }
}
#endif
