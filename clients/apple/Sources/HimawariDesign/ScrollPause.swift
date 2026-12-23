import SwiftUI

extension EnvironmentValues {
    @Entry var scrolling = false
}

private struct PausesWhileScrolling: ViewModifier {
    @State private var scrolling = false

    func body(content: Content) -> some View {
        content
            .environment(\.scrolling, scrolling)
            .onScrollPhaseChange { _, phase in scrolling = phase.isScrolling }
    }
}

public extension View {
    func pausesAvatarWhileScrolling() -> some View {
        modifier(PausesWhileScrolling())
    }
}
