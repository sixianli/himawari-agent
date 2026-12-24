import AppKit
import Foundation
import SceneKit
import Synchronization

final class Count: Sendable {
    private let held = Atomic(0)
    var now: Int { held.load(ordering: .relaxed) }
    func up() { held.wrappingAdd(1, ordering: .relaxed) }
}

setvbuf(stdout, nil, _IOLBF, 0)
let mode = CommandLine.arguments[1]
let seconds = Double(CommandLine.arguments[2]) ?? 12
let end = Date().addingTimeInterval(seconds)

nonisolated func lagging(_ node: SCNNode) -> Int {
    let shown = node.presentation
    let same = simd_distance(shown.simdPosition, node.simdPosition) < 1e-4
        && simd_distance(shown.simdScale, node.simdScale) < 1e-4
        && shown.isHidden == node.isHidden
    return (same ? 0 : 1) + node.childNodes.map(lagging).reduce(0, +)
}

nonisolated func count(_ node: SCNNode) -> Int { 1 + node.childNodes.map(count).reduce(0, +) }

nonisolated func draw(_ frames: Range<Int>, _ driver: AvatarDriver) {
    let renderer = SCNRenderer(device: nil, options: nil)
    let delegate: any SCNSceneRendererDelegate = driver
    for frame in frames { delegate.renderer?(renderer, updateAtTime: Double(frame) / 30) }
}

nonisolated func pending(_ place: String) {
    let built = AvatarScene(pixels: 174)
    let motion = AvatarMotion(mood: .working, seed: 7)
    let root = built.scene.rootNode
    let afterInit = lagging(root)
    built.apply(motion.settled())
    let afterFirst = lagging(root)
    var later: [Int] = []
    for _ in 0 ..< 5 {
        for _ in 0 ..< 20 { built.apply(motion.step(1.0 / 30)) }
        later.append(lagging(root))
    }
    print("PENDING \(place) nodes=\(count(root)) after_init=\(afterInit) after_first=\(afterFirst) later=\(later)")
}

@MainActor func go() {
_ = NSApplication.shared
NSApplication.shared.setActivationPolicy(.accessory)

func spin(_ time: TimeInterval) { RunLoop.main.run(until: Date().addingTimeInterval(time)) }

switch mode {
case "pending":
    pending("main")
    let done = Count()
    Task.detached { pending("cooperative"); done.up() }
    while done.now == 0 { spin(0.01) }
case "threads":
    let total = Count()
    for mood in [AvatarMood.working, .answering, .idle, .thinking] {
        Task.detached {
            while Date() < end {
                let built = AvatarScene(pixels: 108)
                let motion = AvatarMotion(mood: mood, seed: 7)
                for _ in 0 ..< 600 where Date() < end { built.apply(motion.step(1.0 / 30)); total.up() }
            }
        }
    }
    while Date() < end { _ = AvatarDriver(mood: .thinking, pixels: 174); spin(0.02) }
    spin(0.3)
    print("DONE frames=\(total.now)")
case "handover":
    var turns = 0
    while Date() < end {
        let driver = AvatarDriver(mood: AvatarMood.allCases[turns % AvatarMood.allCases.count], pixels: 174)
        driver.want(.answering)
        let drawn = Count()
        Thread.detachNewThread { draw(0 ..< 40, driver); drawn.up() }
        while drawn.now == 0 { spin(0.001) }
        turns += 1
    }
    print("DONE turns=\(turns)")
case "view":
    var turns = 0
    var windows: [NSWindow] = []
    while Date() < end {
        windows.forEach { $0.close() }
        let view = SCNView(frame: NSRect(x: 0, y: 0, width: 87, height: 87), options: nil)
        let driver = AvatarDriver(mood: .thinking, pixels: 174)
        AvatarPlayback.prepare(view, driver: driver)
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        windows = [window]
        AvatarPlayback.run(view, driver: driver, still: false, shown: true)
        for mood in [AvatarMood.answering, .working, .idle, .offline] {
            driver.want(mood)
            AvatarPlayback.run(view, driver: driver, still: false, shown: true)
            spin(0.4)
        }
        turns += 1
    }
    print("DONE views=\(turns)")
default:
    exit(64)
}
}

MainActor.assumeIsolated { go() }
