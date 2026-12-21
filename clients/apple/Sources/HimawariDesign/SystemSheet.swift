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
