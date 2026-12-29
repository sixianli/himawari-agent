import Foundation
import Observation

@MainActor
@Observable
public final class CoveringScroll {
    public static let shared = CoveringScroll()
    public static let holdsAtMost = Duration.seconds(10)

    @ObservationIgnored private var screens: Set<String> = []
    @ObservationIgnored private var limit: Task<Void, Never>?
    @ObservationIgnored private let holdsAtMost: Duration
    private var releases = 0

    public init(holdsAtMost: Duration = CoveringScroll.holdsAtMost) {
        self.holdsAtMost = holdsAtMost
    }

    public func began(_ screen: String) {
        guard screens.insert(screen).inserted, screens.count == 1 else { return }
        limit = Task { [weak self, holdsAtMost] in
            try? await Task.sleep(for: holdsAtMost)
            guard !Task.isCancelled else { return }
            self?.release()
        }
    }

    public func ended(_ screen: String) {
        guard screens.remove(screen) != nil, screens.isEmpty else { return }
        release()
    }

    public func holdsUntilReleased() -> Bool {
        guard !screens.isEmpty else { return false }
        _ = releases
        return true
    }

    private func release() {
        limit?.cancel()
        limit = nil
        screens = []
        releases += 1
    }
}

@MainActor
public final class KeptWhileCoveringScrolls<Shown> {
    private var last: Shown?

    public init() {}

    public func show(_ scroll: CoveringScroll = .shared, _ make: () -> Shown) -> Shown {
        if let last, scroll.holdsUntilReleased() { return last }
        let made = make()
        last = made
        return made
    }
}
