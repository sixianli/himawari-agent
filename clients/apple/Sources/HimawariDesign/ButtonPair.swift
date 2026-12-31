import SwiftUI

public struct ButtonPair<Main: View, Other: View>: View {
    private let main: Main
    private let other: Other
    #if !os(macOS)
    @Environment(\.dynamicTypeSize) private var typeSize
    #endif

    public init(@ViewBuilder main: () -> Main, @ViewBuilder other: () -> Other) {
        self.main = main()
        self.other = other()
    }

    public var body: some View {
        #if os(macOS)
        DetailButtons {
            main
            other
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #else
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
        #endif
    }

    #if !os(macOS)
    private func wide(_ button: some View) -> some View {
        button
            .controlSize(.large)
            .buttonSizing(.flexible)
    }
    #endif
}
