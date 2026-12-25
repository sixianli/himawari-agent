import SwiftUI

public struct ButtonPair<Main: View, Other: View>: View {
    public enum MainSide {
        case leading
        case trailing
    }

    private let mainSide: MainSide
    private let main: Main
    private let other: Other
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(mainSide: MainSide = .trailing, @ViewBuilder main: () -> Main, @ViewBuilder other: () -> Other) {
        self.mainSide = mainSide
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
                if mainSide == .leading { wide(main) }
                wide(other)
                if mainSide == .trailing { wide(main) }
            }
        }
    }

    private func wide(_ button: some View) -> some View {
        button
            .controlSize(.large)
            .buttonSizing(.flexible)
    }
}
