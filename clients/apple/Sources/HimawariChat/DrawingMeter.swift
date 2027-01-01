#if DEBUG && os(iOS)
import HimawariDesign
import SwiftUI
import UIKit

public struct DrawingMeter: View {
    @State private var words = ""
    private let frames = LateFrames()

    public init() {
        let wanted = UserDefaults.standard.integer(forKey: "HimawariDrawingsAlive")
        if wanted > 0 { DrawingStage.shared.setLiveAtOnce(wanted) }
    }

    public var body: some View {
        Text(words)
            .font(.caption2)
            .accessibilityIdentifier("drawing.meter")
            .task {
                frames.start()
                while !Task.isCancelled {
                    words = Self.reading(frames)
                    try? await Task.sleep(for: .seconds(1))
                }
            }
    }

    private static func reading(_ frames: LateFrames) -> String {
        let pages = DrawingStage.shared.livePages.compactMap { ($0.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value }
        let sizes = Set(pages).filter { $0 > 0 }.map { megabytes(of: $0) }
        return "pages=\(pages.count) processes=\(sizes.count) web=\(sizes) app=\(megabytes(of: getpid())) late=\(frames.late)/\(frames.shown) worst=\(Int(frames.worst * 1000))ms"
    }

    private static func megabytes(of process: Int32) -> Int {
        typealias Read = @convention(c) (Int32, Int32, UnsafeMutableRawPointer) -> Int32
        guard let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "proc_pid_rusage") else { return -1 }
        var usage = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &usage) { unsafeBitCast(found, to: Read.self)(process, RUSAGE_INFO_V4, UnsafeMutableRawPointer($0)) }
        return status == 0 ? Int(usage.ri_phys_footprint / 1_048_576) : -1
    }
}

@MainActor
private final class LateFrames: NSObject {
    private(set) var late = 0
    private(set) var shown = 0
    private(set) var worst: CFTimeInterval = 0
    private var link: CADisplayLink?
    private var last: CFTimeInterval?

    func start() {
        guard link == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func tick(_ link: CADisplayLink) {
        defer { last = link.timestamp }
        guard AnswerPainter.moving, let last else { return }
        let gap = link.timestamp - last
        shown += 1
        if gap > link.duration * 1.5 { late += 1 }
        worst = max(worst, gap)
    }
}
#endif
