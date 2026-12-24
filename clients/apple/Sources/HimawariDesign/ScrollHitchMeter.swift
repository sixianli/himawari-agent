import HimawariCore
import SwiftUI
#if os(iOS)
import QuartzCore
import UIKit

@MainActor
public final class ScrollHitchMeter: NSObject {
    public static let shared = ScrollHitchMeter()
    private static let rate = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)

    private var tally = ScrollHitchTally()
    private var active: [String] = []
    private var link: CADisplayLink?
    private var pace = FramePace()

    public func began(_ screen: String) {
        active.removeAll { $0 == screen }
        active.append(screen)
        guard link == nil else { return }
        pace = FramePace()
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = Self.rate
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    public func ended(_ screen: String) {
        active.removeAll { $0 == screen }
        tally.stopped(screen)
        guard active.isEmpty else { return }
        link?.invalidate()
        link = nil
    }

    public func drain() -> [ScrollHitchSample] {
        tally.drain()
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard let frame = pace.tick(shown: link.timestamp, due: link.targetTimestamp), let screen = active.last else { return }
        tally.frame(screen: screen, interval: frame.interval, expected: frame.promised, at: Date())
    }
}

private struct ScrollHitchMeasuring: ViewModifier {
    let screen: String

    func body(content: Content) -> some View {
        content
            .onScrollPhaseChange { _, phase in
                if phase.isScrolling {
                    ScrollHitchMeter.shared.began(screen)
                } else {
                    ScrollHitchMeter.shared.ended(screen)
                }
            }
            .onDisappear { ScrollHitchMeter.shared.ended(screen) }
    }
}
#endif

public extension View {
    @ViewBuilder
    func measuresScrollHitches(_ screen: String) -> some View {
        #if os(iOS)
        modifier(ScrollHitchMeasuring(screen: screen))
        #else
        self
        #endif
    }
}
