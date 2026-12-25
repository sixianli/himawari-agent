#if os(iOS) || os(macOS)
import Metal
import QuartzCore
import SceneKit
import SwiftUI
import Synchronization

public struct AvatarView: View {
    private let mood: AvatarMood
    private let step: AvatarStep?
    private let side: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames
    @Environment(\.displayScale) private var displayScale

    public init(mood: AvatarMood, step: AvatarStep? = nil, side: CGFloat) {
        self.mood = mood
        self.step = step
        self.side = side
    }

    public var body: some View {
        AvatarCanvas(mood: mood, step: step ?? .unlisted, still: reduceMotion || stillFrames, pixels: Int((side * displayScale).rounded()))
            .frame(width: side, height: side)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

final class AvatarDriver: NSObject, SCNSceneRendererDelegate, Sendable {
    private struct Request {
        var mood: AvatarMood
        var step: AvatarStep
        var still = false
        var halts = 0
        var haltsDrawn = 0
    }

    private struct Stage {
        let scene: AvatarScene
        let motion: AvatarMotion
        var last: TimeInterval?
        var haltsSeen = 0

        mutating func advance(to request: Request, at time: TimeInterval) {
            motion.take(request.step)
            motion.set(request.mood)
            let halted = request.halts != haltsSeen
            haltsSeen = request.halts
            if halted { last = nil }
            if request.still {
                if halted { scene.apply(motion.settled()) }
                return
            }
            let elapsed = last.map { time - $0 } ?? 0
            last = time
            scene.apply(motion.step(elapsed))
        }
    }

    nonisolated(unsafe) let scene: SCNScene
    nonisolated(unsafe) let camera: SCNNode
    private let request: Mutex<Request>
    private let stageOfTheRenderingThread: Mutex<Stage>
    @MainActor weak var view: SCNView?
    private let journal = Mutex<[String]>([])

    var journalText: String { journal.withLock { $0.joined(separator: " ") } }

    func note(_ line: String) {
        journal.withLock { if $0.count < 60 { $0.append(line) } }
    }

    init(mood: AvatarMood, step: AvatarStep = .unlisted, pixels: Int) {
        let built = AvatarScene(pixels: pixels)
        let motion = AvatarMotion(mood: mood)
        motion.take(step)
        built.apply(motion.settled())
        scene = built.scene
        camera = built.camera
        request = Mutex(Request(mood: mood, step: step))
        stageOfTheRenderingThread = Mutex(Stage(scene: built, motion: motion))
        super.init()
    }

    func want(_ mood: AvatarMood, doing step: AvatarStep = .unlisted) {
        request.withLock {
            $0.mood = mood
            $0.step = step
        }
    }

    func want(still: Bool, shown: Bool) {
        request.withLock {
            $0.still = still
            if still || !shown { $0.halts += 1 }
        }
    }

    var stillFrameIsDrawn: Bool {
        request.withLock { $0.still && $0.haltsDrawn == $0.halts }
    }

    func renderer(_ renderer: any SCNSceneRenderer, updateAtTime time: TimeInterval) {
        let wanted = request.withLock { $0 }
        let seen = renderer.currentViewport.size
        note("u\(wanted.halts):\(Int(seen.width))x\(Int(seen.height))")
        stageOfTheRenderingThread.withLockIfAvailable { $0.advance(to: wanted, at: time) }
    }

    func renderer(_ renderer: any SCNSceneRenderer, didRenderScene scene: SCNScene, atTime time: TimeInterval) {
        let seen = renderer.currentViewport.size
        note("d:\(Int(seen.width))x\(Int(seen.height)):\(renderer.currentRenderCommandEncoder == nil ? "none" : "enc")")
        guard let drawn = stageOfTheRenderingThread.withLockIfAvailable({ $0.haltsSeen }) else { return }
        let finished = request.withLock { request in
            guard request.still, request.haltsDrawn != drawn, drawn == request.halts else { return false }
            request.haltsDrawn = drawn
            return true
        }
        guard finished else { return }
        note("ok")
        Task { @MainActor in
            guard let view = self.view else { return }
            AvatarPlayback.rest(view, driver: self)
        }
    }
}

@MainActor
enum AvatarPlayback {
    static func prepare(_ view: SCNView, driver: AvatarDriver) {
        driver.view = view
        view.delegate = driver
        view.scene = driver.scene
        view.pointOfView = driver.camera
        view.antialiasingMode = .multisampling4X
        view.preferredFramesPerSecond = AvatarMotion.framesPerSecond
        view.allowsCameraControl = false
    }

    static func run(_ view: SCNView, driver: AvatarDriver, still: Bool, shown: Bool) {
        driver.want(still: still, shown: shown)
        driver.note("RUN\(still ? "s" : "m")\(shown ? 1 : 0):\(Int(view.bounds.width))")
        play(view, shown)
    }

    static func rest(_ view: SCNView, driver: AvatarDriver) {
        guard driver.stillFrameIsDrawn else { return driver.note("STALE") }
        driver.note("REST:\(Int(view.bounds.width))")
        play(view, false)
    }

    private static func play(_ view: SCNView, _ playing: Bool) {
        view.rendersContinuously = playing
        view.isPlaying = playing
    }
}

#if os(iOS)
final class AvatarSurface: SCNView {
    var onWindow: @MainActor (Bool) -> Void = { _ in }

    override init(frame: CGRect, options: [String: Any]? = nil) {
        super.init(frame: frame, options: options)
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    override var accessibilityElements: [Any]? {
        get { [] }
        set {}
    }

    override func accessibilityElementCount() -> Int { 0 }

    override func accessibilityElement(at index: Int) -> Any? { nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        onWindow(window != nil)
        guard let window, let driver = delegate as? AvatarDriver else { return }
        driver.note("WIN:\(Int(bounds.width))")
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            let label = UILabel(frame: CGRect(x: 8, y: 250, width: window.bounds.width - 16, height: 260))
            label.numberOfLines = 0
            label.font = .monospacedSystemFont(ofSize: 13, weight: .bold)
            label.backgroundColor = .white
            label.textColor = .black
            let drawable = (self.layer as? CAMetalLayer)?.drawableSize ?? .zero
            label.text = driver.journalText + " LAYER:\(type(of: self.layer)):\(Int(drawable.width)) b\(Int(self.bounds.width)) play\(self.isPlaying)"
            window.addSubview(label)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        (delegate as? AvatarDriver)?.note("LAY:\(Int(bounds.width))")
    }
}

struct AvatarCanvas: UIViewRepresentable {
    let mood: AvatarMood
    let step: AvatarStep
    let still: Bool
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(mood: mood, step: step, pixels: pixels)
    }

    func makeUIView(context: Context) -> AvatarSurface {
        let view = AvatarSurface(frame: .zero)
        AvatarPlayback.prepare(view, driver: context.coordinator)
        view.backgroundColor = .clear
        view.isOpaque = false
        view.isUserInteractionEnabled = false
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown)
        }
        return view
    }

    func updateUIView(_ view: AvatarSurface, context: Context) {
        context.coordinator.want(mood, doing: step)
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown)
        }
        AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: view.window != nil)
    }

    static func dismantleUIView(_ view: AvatarSurface, coordinator: AvatarDriver) {
        view.isPlaying = false
        view.delegate = nil
    }
}
#else
final class AvatarSurface: SCNView {
    var onWindow: @MainActor (Bool) -> Void = { _ in }

    override func isAccessibilityElement() -> Bool { false }

    override func accessibilityChildren() -> [Any]? { [] }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        onWindow(window != nil)
    }
}

struct AvatarCanvas: NSViewRepresentable {
    let mood: AvatarMood
    let step: AvatarStep
    let still: Bool
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(mood: mood, step: step, pixels: pixels)
    }

    func makeNSView(context: Context) -> AvatarSurface {
        let view = AvatarSurface(frame: .zero)
        AvatarPlayback.prepare(view, driver: context.coordinator)
        view.backgroundColor = .clear
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown)
        }
        return view
    }

    func updateNSView(_ view: AvatarSurface, context: Context) {
        context.coordinator.want(mood, doing: step)
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown)
        }
        AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: view.window != nil)
    }

    static func dismantleNSView(_ view: AvatarSurface, coordinator: AvatarDriver) {
        view.isPlaying = false
        view.delegate = nil
    }
}
#endif
#endif
