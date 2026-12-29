import SwiftUI

public struct EndOfListLoader<Loaded: Equatable>: View {
    private let loaded: Loaded
    private let loadMore: () async -> Void

    public init(after loaded: Loaded, loadMore: @escaping () async -> Void) {
        self.loaded = loaded
        self.loadMore = loadMore
    }

    public var body: some View {
        ProgressView()
            .frame(maxWidth: .infinity)
            .task(id: loaded) { await loadMore() }
    }
}
