#if os(iOS) || os(macOS)
import SceneKit
import SwiftUI
import Synchronization

public struct AvatarView: View {
    private let mood: AvatarMood
    private let side: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames
    @Environment(\.displayScale) private var displayScale

    public init(mood: AvatarMood, side: CGFloat) {
        self.mood = mood
        self.side = side
    }

    public var body: some View {
        AvatarCanvas(mood: mood, still: reduceMotion || stillFrames, pixels: Int((side * displayScale).rounded()))
            .frame(width: side, height: side)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

final class AvatarDriver: NSObject, SCNSceneRendererDelegate, @unchecked Sendable {
    let scene: AvatarScene
    private let motion: AvatarMotion
    private let wanted: Mutex<AvatarMood>
    private var last: TimeInterval?

    init(mood: AvatarMood, pixels: Int) {
        scene = AvatarScene(pixels: pixels)
        motion = AvatarMotion(mood: mood)
        wanted = Mutex(mood)
        super.init()
        scene.apply(motion.settled())
    }

    func want(_ mood: AvatarMood) {
        wanted.withLock { $0 = mood }
    }

    func holdStill() {
        motion.set(wanted.withLock { $0 })
        last = nil
        scene.apply(motion.settled())
    }

    func renderer(_ renderer: any SCNSceneRenderer, updateAtTime time: TimeInterval) {
        motion.set(wanted.withLock { $0 })
        let elapsed = last.map { time - $0 } ?? 0
        last = time
        scene.apply(motion.step(elapsed))
    }

    func paused() {
        last = nil
    }
}

@MainActor
enum AvatarPlayback {
    static func prepare(_ view: SCNView, driver: AvatarDriver) {
        view.scene = driver.scene.scene
        view.pointOfView = driver.scene.camera
        view.delegate = driver
        view.antialiasingMode = .multisampling4X
        view.preferredFramesPerSecond = AvatarMotion.framesPerSecond
        view.allowsCameraControl = false
    }

    static func run(_ view: SCNView, driver: AvatarDriver, still: Bool, shown: Bool) {
        let playing = shown && !still
        view.rendersContinuously = playing
        view.isPlaying = playing
        if !playing { driver.paused() }
        if still { driver.holdStill() }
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
    let still: Bool
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(mood: mood, pixels: pixels)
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
        context.coordinator.want(mood)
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
    let still: Bool
    let pixels: Int

    func makeCoordinator() -> AvatarDriver {
        AvatarDriver(mood: mood, pixels: pixels)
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
        context.coordinator.want(mood)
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
