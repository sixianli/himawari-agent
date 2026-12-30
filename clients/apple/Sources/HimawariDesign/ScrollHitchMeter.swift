import HimawariCore
import SwiftUI
#if os(iOS)
import MetricKit
import QuartzCore
import UIKit
import os

@MainActor
public final class ScrollHitchMeter: NSObject {
    public static let shared = ScrollHitchMeter()
    private static let rate = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)

    private var tally = ScrollHitchTally()
    private var active: [String] = []
    private var link: CADisplayLink?
    private var pace = FramePace()
    private var logs: [String: OSLog] = [:]
    private var workSeen = MainWorkTotals()

    public func began(_ screen: String) {
        if !active.contains(screen) {
            mxSignpostAnimationIntervalBegin(log: log(for: screen), name: "scroll")
        }
        active.removeAll { $0 == screen }
        active.append(screen)
        guard link == nil else { return }
        pace = FramePace()
        workSeen = MainWork.shared.reading()
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = Self.rate
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    public func ended(_ screen: String) {
        if active.contains(screen) {
            mxSignpost(.end, log: log(for: screen), name: "scroll")
        }
        active.removeAll { $0 == screen }
        tally.stopped(screen)
        guard active.isEmpty else { return }
        link?.invalidate()
        link = nil
    }

    private func log(for screen: String) -> OSLog {
        if let log = logs[screen] { return log }
        let info = Bundle.main.infoDictionary
        let signpost = ScrollSignpost(
            appVersion: info?["CFBundleShortVersionString"] as? String ?? "unknown",
            appBuild: info?["CFBundleVersion"] as? String ?? "unknown",
            screen: screen
        )
        let log = MXMetricManager.makeLogHandle(category: signpost.category)
        logs[screen] = log
        return log
    }

    public func drain() -> [ScrollHitchSample] {
        tally.drain()
    }

    @objc private func tick(_ link: CADisplayLink) {
        let done = MainWork.shared.reading()
        defer { workSeen = done }
        guard let frame = pace.tick(shown: link.timestamp, due: link.targetTimestamp), let screen = active.last else { return }
        tally.frame(screen: screen, interval: frame.interval, expected: frame.promised, work: done.since(workSeen), at: Date())
    }
}

private struct ScrollHitchMeasuring: ViewModifier {
    let screen: String

    func body(content: Content) -> some View {
        content
            .onScrollPhaseChange { _, phase in
                if phase.isScrolling {
                    ScrollHitchMeter.shared.began(screen)
                    CoveringScroll.shared.began(screen)
                } else {
                    stopped()
                }
            }
            .onDisappear { stopped() }
    }

    private func stopped() {
        ScrollHitchMeter.shared.ended(screen)
        CoveringScroll.shared.ended(screen)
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
