import SwiftUI

public enum PinnedBar {
    public static let identifierPrefix = "pinned."
}

public extension View {
    func pinnedBar(_ name: String) -> some View {
        accessibilityElement(children: .contain)
            .accessibilityIdentifier(PinnedBar.identifierPrefix + name)
    }
}
