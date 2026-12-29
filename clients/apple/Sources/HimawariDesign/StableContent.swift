import SwiftUI

public struct StableContent<Key: Equatable & Sendable, Content: View>: View, Equatable {
    nonisolated let key: Key
    let content: () -> Content

    public init(key: Key, @ViewBuilder content: @escaping () -> Content) {
        self.key = key
        self.content = content
    }

    public nonisolated static func == (lhs: StableContent, rhs: StableContent) -> Bool {
        lhs.key == rhs.key
    }

    public var body: some View {
        content()
    }
}
