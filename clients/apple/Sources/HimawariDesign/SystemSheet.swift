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
        return frame(minWidth: DesignTokens.Mac.settingsWidth, minHeight: DesignTokens.Mac.settingsHeight)
        #else
        return self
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
    }
}
