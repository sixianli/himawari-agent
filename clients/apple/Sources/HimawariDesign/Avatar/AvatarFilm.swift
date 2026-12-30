#if os(macOS) && DEBUG
import AppKit
import Metal
import SceneKit

@MainActor
public enum AvatarFilm {
    static let side = 120
    static let across = 12
    static let down = 6

    public static func strip(_ mood: AvatarMood, framesPerSecond: Double) -> CGImage? {
        guard let device = MTLCreateSystemDefaultDevice() else { return nil }
        let renderer = SCNRenderer(device: device, options: nil)
        let stage = AvatarScene(pixels: side)
        let motion = AvatarMotion(mood: .idle, seed: 7)
        motion.set(mood)
        renderer.scene = stage.scene
        renderer.pointOfView = stage.camera
        guard let colours = CGColorSpace(name: CGColorSpace.sRGB),
              let sheet = CGContext(data: nil, width: across * side, height: down * side, bitsPerComponent: 8, bytesPerRow: 0, space: colours, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        for frame in 0 ..< across * down {
            stage.apply(motion.step(1 / framesPerSecond))
            let picture = renderer.snapshot(atTime: Double(frame) / framesPerSecond, with: CGSize(width: side, height: side), antialiasingMode: .multisampling4X)
            guard let drawn = picture.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
            sheet.draw(drawn, in: CGRect(x: frame % across * side, y: (down - 1 - frame / across) * side, width: side, height: side))
        }
        return sheet.makeImage()
    }
}
#endif
