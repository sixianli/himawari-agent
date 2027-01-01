#if os(iOS) || os(macOS)
import HimawariCore
import SceneKit
import SwiftUI
import Synchronization

public struct AvatarView: View {
    private let mood: AvatarMood
    private let step: AvatarStep?
    private let side: CGFloat
    private let look: ShownLook?
    private let still: Bool
    @Environment(\.looks) private var looks
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames
    @Environment(\.scrolling) private var scrolling
    @Environment(\.displayScale) private var displayScale

    public init(mood: AvatarMood, step: AvatarStep? = nil, side: CGFloat, look: ShownLook? = nil, still: Bool = false) {
        self.look = look
        self.still = still
        self.mood = mood
        self.step = step
        self.side = side
    }

    public var body: some View {
        AvatarCanvas(look: look ?? looks?.shown ?? Looks.worn, mood: mood, step: step ?? .unlisted, still: still || reduceMotion || stillFrames, paused: scrolling, pixels: Int((side * displayScale).rounded()))
            .frame(width: side, height: side)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

final class AvatarDriver: NSObject, SCNSceneRendererDelegate, Sendable {
    private struct Request {
        var look: ShownLook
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
            scene.wear(request.look)
            motion.take(request.step)
            motion.set(request.mood)
            let halted = request.halts != haltsSeen
            haltsSeen = request.halts
            if halted { last = nil }
            if request.still {
                if halted { scene.apply(motion.settled(), settled: true) }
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

    init(look: ShownLook = .sunflower, mood: AvatarMood, step: AvatarStep = .unlisted, pixels: Int) {
        let built = AvatarScene(pixels: pixels, look: look)
        let motion = AvatarMotion(mood: mood)
        motion.take(step)
        built.apply(motion.settled(), settled: true)
        scene = built.scene
        camera = built.camera
        request = Mutex(Request(look: look, mood: mood, step: step))
        stageOfTheRenderingThread = Mutex(Stage(scene: built, motion: motion))
        super.init()
    }

    func want(_ mood: AvatarMood, doing step: AvatarStep = .unlisted, as look: ShownLook = .sunflower) {
        request.withLock {
            $0.look = look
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
        stageOfTheRenderingThread.withLockIfAvailable { $0.advance(to: wanted, at: time) }
    }

    func renderer(_ renderer: any SCNSceneRenderer, didRenderScene scene: SCNScene, atTime time: TimeInterval) {
        guard let drawn = stageOfTheRenderingThread.withLockIfAvailable({ $0.haltsSeen }) else { return }
        let finished = request.withLock { request in
            guard request.still, request.haltsDrawn != drawn, drawn == request.halts else { return false }
            request.haltsDrawn = drawn
            return true
        }
        guard finished else { return }
        Task { @MainActor in
            guard let view = self.view else { return }
            AvatarPlayback.rest(view, driver: self)
        }
    }
}

@MainActor
public enum AvatarPlayback {
    private static var waitingForAStillFrame: Set<ObjectIdentifier> = []

    public static var everyStillAvatarIsDrawn: Bool { waitingForAStillFrame.isEmpty }

    static func waitsForAStillFrame(_ driver: AvatarDriver) -> Bool {
        waitingForAStillFrame.contains(ObjectIdentifier(driver))
    }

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
        if still, shown {
            waitingForAStillFrame.insert(ObjectIdentifier(driver))
        } else {
            waitingForAStillFrame.remove(ObjectIdentifier(driver))
        }
        play(view, shown)
    }

    static func rest(_ view: SCNView, driver: AvatarDriver) {
        guard driver.stillFrameIsDrawn else { return }
        waitingForAStillFrame.remove(ObjectIdentifier(driver))
        play(view, false)
    }

    static func end(_ view: SCNView, driver: AvatarDriver) {
        waitingForAStillFrame.remove(ObjectIdentifier(driver))
        view.isPlaying = false
        view.delegate = nil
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
    }
}

struct AvatarCanvas: UIViewRepresentable {
    let look: ShownLook
    let mood: AvatarMood
    let step: AvatarStep
    let still: Bool
    var paused = false
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(look: look, mood: mood, step: step, pixels: pixels)
    }

    func makeUIView(context: Context) -> AvatarSurface {
        let view = AvatarSurface(frame: .zero)
        AvatarPlayback.prepare(view, driver: context.coordinator)
        view.backgroundColor = .clear
        view.isOpaque = false
        view.isUserInteractionEnabled = false
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown && !paused)
        }
        return view
    }

    func updateUIView(_ view: AvatarSurface, context: Context) {
        context.coordinator.want(mood, doing: step, as: look)
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown && !paused)
        }
        AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: view.window != nil && !paused)
    }

    static func dismantleUIView(_ view: AvatarSurface, coordinator: AvatarDriver) {
        AvatarPlayback.end(view, driver: coordinator)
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
    let look: ShownLook
    let mood: AvatarMood
    let step: AvatarStep
    let still: Bool
    var paused = false
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(look: look, mood: mood, step: step, pixels: pixels)
    }

    func makeNSView(context: Context) -> AvatarSurface {
        let view = AvatarSurface(frame: .zero)
        AvatarPlayback.prepare(view, driver: context.coordinator)
        view.backgroundColor = .clear
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown && !paused)
        }
        return view
    }

    func updateNSView(_ view: AvatarSurface, context: Context) {
        context.coordinator.want(mood, doing: step, as: look)
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown && !paused)
        }
        AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: view.window != nil && !paused)
    }

    static func dismantleNSView(_ view: AvatarSurface, coordinator: AvatarDriver) {
        AvatarPlayback.end(view, driver: coordinator)
    }
}
#endif
#endif
