#if os(macOS)
import Foundation
import Metal
import SceneKit
import Testing
@testable import HimawariDesign

@MainActor
struct AvatarRenderCostProbe {
    struct Variant {
        let name: String
        let mood: AvatarMood
        let msaa: SCNAntialiasingMode
        let hdr: Bool
        let shadows: Bool
        let hidePlanes: Bool
        let empty: Bool
    }

    private func cpu() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        return Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) + Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1_000_000
    }

    private func measure(_ variant: Variant, frames: Int) -> String {
        let avatar = AvatarScene(pixels: 261)
        let motion = AvatarMotion(mood: variant.mood, seed: 7)
        let renderer = SCNRenderer(device: MTLCreateSystemDefaultDevice(), options: nil)
        renderer.scene = variant.empty ? SCNScene() : avatar.scene
        renderer.pointOfView = avatar.camera
        avatar.camera.camera?.wantsHDR = variant.hdr
        avatar.scene.rootNode.enumerateHierarchy { node, _ in
            if let light = node.light, !variant.shadows { light.castsShadow = false }
        }
        for _ in 0 ..< 30 { avatar.apply(motion.step(1.0 / 30)) }
        var applyCPU = 0.0
        let wallStart = Date()
        let cpuStart = cpu()
        var time = 1.0
        for _ in 0 ..< frames {
            let a = cpu()
            avatar.apply(motion.step(1.0 / 30))
            applyCPU += cpu() - a
            if variant.hidePlanes {
                avatar.scene.rootNode.enumerateHierarchy { node, _ in
                    if node.geometry is SCNPlane, node.renderingOrder < 3 || node.renderingOrder > 4 { node.isHidden = true }
                }
            }
            time += 1.0 / 30
            _ = renderer.snapshot(atTime: time, with: CGSize(width: 261, height: 261), antialiasingMode: variant.msaa)
        }
        let wall = Date().timeIntervalSince(wallStart) / Double(frames) * 1000
        let total = (cpu() - cpuStart) / Double(frames) * 1000
        return String(format: "AVATAR_COST %@ wall=%.1fms cpu=%.1fms apply=%.2fms", variant.name, wall, total, applyCPU / Double(frames) * 1000)
    }

    @Test func probe() {
        let frames = 120
        let variants = [
            Variant(name: "empty", mood: .idle, msaa: .none, hdr: false, shadows: false, hidePlanes: false, empty: true),
            Variant(name: "idle", mood: .idle, msaa: .multisampling4X, hdr: true, shadows: true, hidePlanes: false, empty: false),
            Variant(name: "answering", mood: .answering, msaa: .multisampling4X, hdr: true, shadows: true, hidePlanes: false, empty: false),
            Variant(name: "answering-noPlanes", mood: .answering, msaa: .multisampling4X, hdr: true, shadows: true, hidePlanes: true, empty: false),
            Variant(name: "answering-noMSAA", mood: .answering, msaa: .none, hdr: true, shadows: true, hidePlanes: false, empty: false),
            Variant(name: "answering-noHDR", mood: .answering, msaa: .multisampling4X, hdr: false, shadows: true, hidePlanes: false, empty: false),
            Variant(name: "answering-noShadow", mood: .answering, msaa: .multisampling4X, hdr: true, shadows: false, hidePlanes: false, empty: false),
            Variant(name: "answering-bare", mood: .answering, msaa: .none, hdr: false, shadows: false, hidePlanes: true, empty: false),
            Variant(name: "finished", mood: .finished, msaa: .multisampling4X, hdr: true, shadows: true, hidePlanes: false, empty: false),
            Variant(name: "idle-again", mood: .idle, msaa: .multisampling4X, hdr: true, shadows: true, hidePlanes: false, empty: false),
        ]
        var lines: [String] = []
        for variant in variants {
            let line = measure(variant, frames: frames)
            print(line)
            lines.append(line)
        }
        print("AVATAR_COST device=\(MTLCreateSystemDefaultDevice()?.name ?? "none")")
        Issue.record("probe only, stops the job early: \(lines.joined(separator: " | "))")
    }
}
#endif
