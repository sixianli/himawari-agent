#if DEBUG && os(iOS)
import HimawariChat
import HimawariCore
import SwiftUI
import UIKit

enum SendBench {
    static let argument = "-HimawariSendBench"
    static let resultFile = "himawari-send-bench.json"
    static let streamingSteps = 40
    static let streamInterval = 0.04
    static let settleSeconds = 4.0

    static var requestedTurns: Int? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: argument), arguments.indices.contains(index + 1) else { return nil }
        return Int(arguments[index + 1])
    }
}

struct SendBenchView: View {
    let turns: Int
    @State private var store: ChatStore

    init(turns: Int) {
        self.turns = turns
        _store = State(initialValue: .demo(DemoChatFixtures.scrollLoad(.realistic, turns: turns)))
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.listClock, DemoChatFixtures.now)
            .task {
                try? await Task.sleep(for: .seconds(SendBench.settleSeconds))
                let report = await SendDriver(store: store, turns: turns).run()
                let file = FileManager.default.temporaryDirectory.appendingPathComponent(SendBench.resultFile)
                let data = (try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])) ?? Data()
                try? data.write(to: file, options: .atomic)
            }
    }
}

@MainActor
final class SendDriver: NSObject {
    private let store: ChatStore
    private let turns: Int
    private var link: CADisplayLink?
    private var last: CFTimeInterval?
    private var deltas: [(at: CFTimeInterval, delta: Double)] = []

    init(store: ChatStore, turns: Int) {
        self.store = store
        self.turns = turns
    }

    func run() async -> [String: Any] {
        let before = Self.capture().filled
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
        let start = CACurrentMediaTime()
        DemoChatFixtures.sendStep(store, step: 0, streamingSteps: SendBench.streamingSteps)
        var samples: [[String: Any]] = []
        func sample(_ label: String) {
            let shot = Self.capture()
            samples.append(["label": label, "atMs": Int((CACurrentMediaTime() - start) * 1000), "filled": shot.filled, "hash": shot.hash, "bottomGap": Self.bottomGap()])
        }
        for _ in 0..<20 {
            try? await Task.sleep(for: .milliseconds(50))
            sample("after-send")
        }
        for step in 1...SendBench.streamingSteps {
            DemoChatFixtures.sendStep(store, step: step, streamingSteps: SendBench.streamingSteps)
            try? await Task.sleep(for: .seconds(SendBench.streamInterval))
        }
        sample("streamed")
        DemoChatFixtures.sendStep(store, step: SendBench.streamingSteps + 1, streamingSteps: SendBench.streamingSteps)
        for _ in 0..<10 {
            try? await Task.sleep(for: .milliseconds(100))
            sample("after-final")
        }
        link.invalidate()
        self.link = nil
        let durations = deltas.map(\.delta)
        let worst = durations.max() ?? 0
        let longFrames = durations.filter { $0 > 0.1 }.count
        let stall = durations.filter { $0 > 0.1 }.reduce(0, +)
        let filledValues = samples.compactMap { $0["filled"] as? Double }
        return [
            "turns": turns,
            "messages": turns * 2,
            "filledBefore": before,
            "filledMin": filledValues.min() ?? 0,
            "blankSamples": filledValues.filter { $0 < 0.01 }.count,
            "distinctCaptures": Set(samples.compactMap { $0["hash"] as? Int }).count,
            "maxBottomGap": samples.compactMap { $0["bottomGap"] as? Double }.max() ?? 0,
            "minBottomGap": samples.compactMap { $0["bottomGap"] as? Double }.min() ?? 0,
            "samples": samples.count,
            "worstFrameMs": (worst * 1000).rounded(),
            "framesOver100ms": longFrames,
            "stallMs": (stall * 1000).rounded(),
            "frames": durations.count,
            "sampleDetail": samples,
        ]
    }

    @objc private func tick(_ link: CADisplayLink) {
        let now = link.timestamp
        if let last { deltas.append((now, now - last)) }
        last = now
    }

    static func bottomGap() -> Double {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        var best: UIScrollView?
        func visit(_ view: UIView) {
            if let scroll = view as? UIScrollView, !(scroll is UITextView), scroll.contentSize.height > (best?.contentSize.height ?? 0) { best = scroll }
            view.subviews.forEach(visit)
        }
        windows.forEach(visit)
        guard let scroll = best else { return -1 }
        let bottom = scroll.contentSize.height + scroll.adjustedContentInset.bottom
        return Double(bottom - (scroll.contentOffset.y + scroll.bounds.height))
    }

    static func capture() -> (filled: Double, hash: Int) {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows).first(where: \.isKeyWindow) ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows).first else { return (-1, 0) }
        let width = 100
        let height = max(1, Int(Double(width) * window.bounds.height / max(window.bounds.width, 1)))
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return (-1, 0) }
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: CGFloat(width) / window.bounds.width, y: -CGFloat(height) / window.bounds.height)
        UIGraphicsPushContext(context)
        window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        UIGraphicsPopContext()
        guard let data = context.data else { return (-1, 0) }
        let pixels = data.bindMemory(to: UInt8.self, capacity: width * height * 4)
        let from = Int(Double(height) * 0.2)
        let to = Int(Double(height) * 0.75)
        var counts: [UInt32: Int] = [:]
        var total = 0
        var hasher = Hasher()
        for y in from..<to {
            for x in 0..<width {
                let offset = (y * width + x) * 4
                let key = UInt32(pixels[offset] >> 3) << 16 | UInt32(pixels[offset + 1] >> 3) << 8 | UInt32(pixels[offset + 2] >> 3)
                counts[key, default: 0] += 1
                hasher.combine(key)
                total += 1
            }
        }
        guard total > 0, let mode = counts.values.max() else { return (-1, 0) }
        return (Double(total - mode) / Double(total), hasher.finalize())
    }
}
#endif
