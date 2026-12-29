import SwiftUI

public struct StableContent<Key: Equatable, Content: View>: View {
    @State private var kept = KeptBuilder<Key, Content>()
    private let key: Key
    private let content: () -> Content

    public init(key: Key, @ViewBuilder content: @escaping () -> Content) {
        self.key = key
        self.content = content
    }

    public var body: some View {
        BuiltContent(builder: kept.builder(for: key, content))
    }
}

@MainActor
final class ContentBuilder<Content: View> {
    let build: () -> Content

    init(_ build: @escaping () -> Content) {
        self.build = build
    }
}

@MainActor
final class KeptBuilder<Key: Equatable, Content: View> {
    private var last: (key: Key, builder: ContentBuilder<Content>)?

    func builder(for key: Key, _ content: @escaping () -> Content) -> ContentBuilder<Content> {
        if let last, last.key == key { return last.builder }
        let made = ContentBuilder(content)
        last = (key, made)
        return made
    }
}

private struct BuiltContent<Content: View>: View {
    let builder: ContentBuilder<Content>

    var body: some View {
        builder.build()
    }
}
