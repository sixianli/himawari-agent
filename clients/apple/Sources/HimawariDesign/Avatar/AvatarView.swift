#if os(iOS) || os(macOS)
import SceneKit
import SwiftUI
import Synchronization

public struct AvatarView: View {
    private let mood: AvatarMood
    private let cargo: AvatarCargo
    private let side: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames
    @Environment(\.scrolling) private var scrolling
    @Environment(\.displayScale) private var displayScale

    public init(mood: AvatarMood, cargo: AvatarCargo, side: CGFloat) {
        self.mood = mood
        self.cargo = cargo
        self.side = side
    }

    public var body: some View {
        AvatarCanvas(mood: mood, cargo: cargo, still: reduceMotion || stillFrames, paused: scrolling, pixels: Int((side * displayScale).rounded()))
            .frame(width: side, height: side)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

final class AvatarDriver: NSObject, SCNSceneRendererDelegate, Sendable {
    private struct Request {
        var mood: AvatarMood
        var cargo: AvatarCargo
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
            motion.carry(request.cargo)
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

    init(mood: AvatarMood, cargo: AvatarCargo = .pollen, pixels: Int) {
        let built = AvatarScene(pixels: pixels)
        let motion = AvatarMotion(mood: mood)
        motion.carry(cargo)
        built.apply(motion.settled())
        scene = built.scene
        camera = built.camera
        request = Mutex(Request(mood: mood, cargo: cargo))
        stageOfTheRenderingThread = Mutex(Stage(scene: built, motion: motion))
        super.init()
    }

    func want(_ mood: AvatarMood, carrying cargo: AvatarCargo = .pollen) {
        request.withLock {
            $0.mood = mood
            $0.cargo = cargo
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

#if DEBUG
public enum AvatarBench {
    public static func buildMilliseconds(pixels: Int) -> Double {
        let clock = ContinuousClock()
        let spent = clock.measure { _ = AvatarDriver(mood: .idle, pixels: pixels) }
        return spent / .milliseconds(1)
    }
}
#endif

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
        play(view, shown)
    }

    static func rest(_ view: SCNView, driver: AvatarDriver) {
        guard driver.stillFrameIsDrawn else { return }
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
    }
}

struct AvatarCanvas: UIViewRepresentable {
    let mood: AvatarMood
    let cargo: AvatarCargo
    let still: Bool
    var paused = false
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(mood: mood, cargo: cargo, pixels: pixels)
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
        context.coordinator.want(mood, carrying: cargo)
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown && !paused)
        }
        AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: view.window != nil && !paused)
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
    let cargo: AvatarCargo
    let still: Bool
    var paused = false
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(mood: mood, cargo: cargo, pixels: pixels)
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
        context.coordinator.want(mood, carrying: cargo)
        view.onWindow = { [weak view] shown in
            guard let view else { return }
            AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: shown && !paused)
        }
        AvatarPlayback.run(view, driver: context.coordinator, still: still, shown: view.window != nil && !paused)
    }

    static func dismantleNSView(_ view: AvatarSurface, coordinator: AvatarDriver) {
        view.isPlaying = false
        view.delegate = nil
    }
}
#endif
#endif
