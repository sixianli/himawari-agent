#if DEBUG
import Foundation
import Observation
import SwiftUI

@MainActor
@Observable
final class TranscriptBuilds {
    static let shared = TranscriptBuilds()
    static let enabled = UserDefaults.standard.bool(forKey: "himawari.chat.builds")
    static let identifier = "chat.transcript.builds"

    private(set) var summary = "rows=0 list=0"
    @ObservationIgnored private var rows = 0
    @ObservationIgnored private var list = 0

    func built() {
        guard Self.enabled else { return }
        rows += 1
        publish()
    }

    func listUpdated() {
        guard Self.enabled else { return }
        list += 1
        publish()
    }

    private func publish() {
        Task { summary = "rows=\(rows) list=\(list)" }
    }
}

struct TranscriptBuildsProbe: View {
    var body: some View {
        if TranscriptBuilds.enabled {
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(TranscriptBuilds.identifier)
                .accessibilityValue(TranscriptBuilds.shared.summary)
        }
    }
}
#endif
