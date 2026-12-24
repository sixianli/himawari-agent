import SwiftUI

struct LatestRead {
    private var started = 0
    private var applied = 0

    mutating func start() -> Int {
        started += 1
        return started
    }

    mutating func accepts(_ read: Int) -> Bool {
        guard read > applied else { return false }
        applied = read
        return true
    }
}

struct ForegroundReturn: Equatable {
    private var away = false

    mutating func returned(to phase: ScenePhase) -> Bool {
        switch phase {
        case .background:
            away = true
            return false
        case .active:
            defer { away = false }
            return away
        default:
            return false
        }
    }
}

struct ModelChoice: Equatable {
    var modelRef: String
    var thinkingLevel: String

    func following(saved: ModelChoice, fresh: ModelChoice) -> ModelChoice {
        self == saved ? fresh : self
    }
}

extension View {
    func rereadsOnReturn(_ reread: @escaping @MainActor () async -> Void) -> some View {
        modifier(RereadOnReturn(reread: reread))
    }
}

private struct RereadOnReturn: ViewModifier {
    let reread: @MainActor () async -> Void
    @State private var foreground = ForegroundReturn()
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content.onChange(of: scenePhase) { _, phase in
            if foreground.returned(to: phase) { Task { await reread() } }
        }
    }
}
