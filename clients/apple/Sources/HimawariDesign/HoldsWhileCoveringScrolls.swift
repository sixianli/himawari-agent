import HimawariCore
import SwiftUI

public struct HoldsWhileCoveringScrolls<Content: View>: View {
    @State private var kept = KeptWhileCoveringScrolls<Content>()
    private let content: () -> Content

    public init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    public var body: some View {
        kept.show { content() }
    }
}
