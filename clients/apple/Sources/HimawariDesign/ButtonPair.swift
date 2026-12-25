import SwiftUI

public struct ButtonPair<Main: View, Other: View>: View {
    private let main: Main
    private let other: Other
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(@ViewBuilder main: () -> Main, @ViewBuilder other: () -> Other) {
        self.main = main()
        self.other = other()
    }

    public var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(spacing: ButtonPairLayout.gap) {
                wide(main)
                wide(other)
            }
        } else {
            HStack(spacing: ButtonPairLayout.gap) {
                wide(other)
                wide(main)
            }
        }
    }

    private func wide(_ button: some View) -> some View {
        button
            .controlSize(.large)
            .buttonSizing(.flexible)
    }
}
