#if DEBUG
import Foundation
import HimawariCore
import Observation
import SwiftUI

@MainActor
@Observable
final class E2ETiming {
    static let shared = E2ETiming()
    static let enabled = ProcessInfo.processInfo.environment["HIMAWARI_E2E_TIMING"] == "1"
    static let identifier = "e2e.timing"
    static let networkIdentifier = "e2e.network"
    private static let limit = 80
    private static let prefixLength = 60

    private(set) var shown: [String] = []
    private(set) var network = ""

    func streamed(_ text: String) {
        guard Self.enabled, !text.isEmpty, shown.count < Self.limit else { return }
        let at = Int(Date().timeIntervalSince1970 * 1000)
        shown.append("\(at)|\(text.count)|\(Data(String(text.prefix(Self.prefixLength)).utf8).base64EncodedString())")
        network = E2ENetworkArrivals.shared.summary
    }

    var summary: String { shown.joined(separator: "\n") }
}

struct E2ETimingProbe: View {
    var body: some View {
        if E2ETiming.enabled {
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(E2ETiming.identifier)
                .accessibilityValue(E2ETiming.shared.summary)
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(E2ETiming.networkIdentifier)
                .accessibilityValue(E2ETiming.shared.network)
        }
    }
}
#endif
