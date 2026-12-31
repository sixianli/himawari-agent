#if os(iOS)
import UIKit

@MainActor
final class TranscriptFollower: NSObject {
    private weak var view: UIScrollView?
    private let latest: @MainActor () -> CGFloat?
    private let stopped: @MainActor () -> Void
    private var link: CADisplayLink?
    private var glide = Glide(from: 0)
    private var placed: CGFloat = 0
    private var shownAt: CFTimeInterval?

    var isMoving: Bool { link != nil }

    init(_ view: UIScrollView, latest: @escaping @MainActor () -> CGFloat?, stopped: @escaping @MainActor () -> Void) {
        self.view = view
        self.latest = latest
        self.stopped = stopped
    }

    func follow() {
        guard link == nil, let view else { return }
        glide = Glide(from: view.contentOffset.y)
        placed = view.contentOffset.y
        shownAt = nil
        let link = CADisplayLink(target: self, selector: #selector(move(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        guard let link else { return }
        link.invalidate()
        self.link = nil
        stopped()
    }

    @objc private func move(_ link: CADisplayLink) {
        guard let view, let target = latest() else { return stop() }
        glide.shift(by: view.contentOffset.y - placed)
        glide.step(toward: target, seconds: link.targetTimestamp - (shownAt ?? link.timestamp))
        shownAt = link.targetTimestamp
        let arrived = glide.hasArrived(at: target)
        view.contentOffset.y = arrived ? target : CGFloat(glide.position)
        placed = view.contentOffset.y
        if arrived { stop() }
    }
}
#endif
