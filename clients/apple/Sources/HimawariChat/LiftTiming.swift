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

    private(set) var openings: [String] = []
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
        openings.append("rebuilds=\(chatRebuilds) longest_ms=\(Int((longestGap * 1000).rounded()))")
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
        }
    }
}
#endif
