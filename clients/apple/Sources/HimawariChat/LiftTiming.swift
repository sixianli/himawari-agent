#if DEBUG && os(iOS)
import Foundation
import Observation
import QuartzCore
import SwiftUI

@MainActor
@Observable
final class LiftTiming: NSObject {
    static let shared = LiftTiming()
    static let enabled = UserDefaults.standard.bool(forKey: "himawari.lift.timing")
    static let identifier = "chat.lift.timing"
    private static let watched: CFTimeInterval = 0.6

    static let movedIdentifier = "chat.lift.moved"
    static let touchesIdentifier = "chat.lift.touches"

    private(set) var openings: [String] = []
    private(set) var moves = 0
    private(set) var touches: [String] = []
    @ObservationIgnored private var wasReady = false
    @ObservationIgnored private var began: CFTimeInterval?
    @ObservationIgnored private var lastFrame: CFTimeInterval = 0
    @ObservationIgnored private var longestGap: CFTimeInterval = 0
    @ObservationIgnored private var chatRebuilds = 0
    @ObservationIgnored private var link: CADisplayLink?

    func pressed() {
        guard Self.enabled, began == nil else { return }
        let now = CACurrentMediaTime()
        began = now
        lastFrame = now
        longestGap = 0
        chatRebuilds = 0
        let link = CADisplayLink(target: self, selector: #selector(frame))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func raised(ready: Bool) {
        wasReady = ready
    }

    func movedAway() {
        if Self.enabled { moves += 1 }
    }

    func touched(_ touch: UITouch, beside: Bool, ownPress: Bool, bubble: CGRect) {
        guard Self.enabled else { return }
        let place = touch.location(in: nil)
        let late = Int(((ProcessInfo.processInfo.systemUptime - touch.timestamp) * 1000).rounded())
        let taken = beside ? "beside" : ownPress ? "own-press" : "taken"
        touches.append("\(taken) late_ms=\(late) at=\(Int(place.x)),\(Int(place.y)) bubble=\(Int(bubble.minX))...\(Int(bubble.maxX))")
    }

    func chatRebuilt() {
        if began != nil { chatRebuilds += 1 }
    }

    @objc private func frame() {
        guard let began else { return }
        let now = CACurrentMediaTime()
        longestGap = max(longestGap, now - lastFrame)
        lastFrame = now
        guard now - began >= Self.watched else { return }
        link?.invalidate()
        link = nil
        self.began = nil
        openings.append("rebuilds=\(chatRebuilds) longest_ms=\(Int((longestGap * 1000).rounded())) ready=\(wasReady ? 1 : 0)")
    }
}

struct LiftTimingProbe: View {
    var body: some View {
        if LiftTiming.enabled {
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(LiftTiming.identifier)
                .accessibilityValue(LiftTiming.shared.openings.joined(separator: "\n"))
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(LiftTiming.movedIdentifier)
                .accessibilityValue(String(LiftTiming.shared.moves))
            Color.clear
                .frame(width: .zero, height: .zero)
                .accessibilityElement()
                .accessibilityIdentifier(LiftTiming.touchesIdentifier)
                .accessibilityValue(LiftTiming.shared.touches.joined(separator: "\n"))
        }
    }
}
#endif
