import SwiftUI

public struct SystemCloseButton: View {
    private let action: () -> Void

    public init(action: @escaping () -> Void) {
        self.action = action
    }

    public var body: some View {
        Button(role: .close, action: action)
    }
}

public extension View {
    func roomOnMac() -> some View {
        #if os(macOS)
        return frame(minWidth: DesignTokens.Mac.sheetWidth, minHeight: DesignTokens.Mac.sheetHeight)
            .ownPageHeader()
        #else
        return self
        #endif
    }

    func sheetHeights(_ heights: Set<PresentationDetent>) -> some View {
        #if os(macOS)
        return roomOnMac()
        #else
        return modifier(SheetHeights(heights: heights))
        #endif
    }

    func systemSheetBar(_ title: Text, close: @escaping () -> Void) -> some View {
        navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    SystemCloseButton(action: close)
                }
            }
    }

    func systemSheet(_ title: Text, close: @escaping () -> Void) -> some View {
        NavigationStack {
            systemSheetBar(title, close: close)
        }
        #if os(macOS)
        .ownPageHeader()
        #endif
    }
}

#if !os(macOS)
private struct SheetHeights: ViewModifier {
    @Environment(\.dynamicTypeSize) private var typeSize
    let heights: Set<PresentationDetent>

    func body(content: Content) -> some View {
        content.presentationDetents(typeSize.isAccessibilitySize && heights.contains(.large) ? [.large] : heights)
    }
}
#endif
