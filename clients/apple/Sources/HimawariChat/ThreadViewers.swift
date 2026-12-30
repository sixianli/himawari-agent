public struct ThreadViewers: Sendable {
    public enum Viewer: Sendable, Equatable {
        case chat
        case page(String)
        case quickInput
    }

    private var looking: [(viewer: Viewer, threadId: String)] = []

    var shown: String? { looking.last?.threadId }

    mutating func look(at threadId: String, _ viewer: Viewer) {
        leave(viewer)
        looking.append((viewer, threadId))
    }

    mutating func leave(_ viewer: Viewer) {
        looking.removeAll { $0.viewer == viewer }
    }
}
