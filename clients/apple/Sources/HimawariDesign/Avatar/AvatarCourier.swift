#if os(iOS) || os(macOS)
import CoreGraphics
import Foundation
import SceneKit
import simd

enum AvatarCourierLook {
    static let honey = AvatarRGB(0xFFC62E)
    static let stripe = AvatarRGB(0x4A2713)
    static let cream = AvatarRGB(0xFFDF9A)
    static let ruff = AvatarRGB(0xFFF0C8)
    static let brown = AvatarRGB(0x6A3C1D)
    static let hair = AvatarRGB(0x74421F)
    static let face = AvatarRGB(0xFFE9C4)
    static let cheek = AvatarRGB(0xFFA28B)
    static let ink = AvatarRGB(0x2A150A)
    static let glint = AvatarRGB(0x8A4A1C)
    static let mouth = AvatarRGB(0x8A2C20)
    static let vein = AvatarRGB(0xB3D0E8)
    static let wing: [(at: Float, color: AvatarRGB)] = [(0, AvatarRGB(0xFFF7E8)), (0.45, AvatarRGB(0xE6F1FF)), (0.75, AvatarRGB(0xCFE0FF)), (1, AvatarRGB(0xF3D2F0))]
    static let sea = AvatarRGB(0x39A5EA)
    static let land = AvatarRGB(0x79CF58)
    static let continents: [(x: Double, y: Double, w: Double, h: Double)] = [
        (60, 78, 46, 32), (92, 128, 24, 40), (104, 182, 20, 32), (236, 74, 46, 26), (262, 140, 34, 46),
        (352, 78, 66, 36), (388, 122, 34, 22), (430, 184, 32, 20), (160, 36, 20, 12),
    ]
    static let pollenFluff = AvatarRGB(0xFFD23C)
    static let bands: [(from: Double, to: Double, color: AvatarRGB)] = [
        (0, 0.102, stripe), (0.102, 0.273, honey), (0.273, 0.445, stripe), (0.445, 0.586, honey), (0.586, 0.75, stripe), (0.75, 1, honey),
    ]

    static func coat(_ below: Double) -> AvatarRGB {
        bands.first { below < $0.to }?.color ?? honey
    }

    static func wing(_ point: SIMD2<Float>) -> AvatarRGB {
        let up = min(1, max(0, point.y / 0.72))
        let next = wing.firstIndex { up <= $0.at } ?? wing.count - 1
        let a = wing[max(0, next - 1)]
        let b = wing[next]
        return next == 0 ? b.color : a.color.mixed(with: b.color, Double((up - a.at) / (b.at - a.at)))
    }

    static func globe(across: Double, below: Double) -> AvatarRGB {
        let x = across * 512
        let y = below * 256
        if y < 12 || y > 244 { return AvatarLook.paper }
        let lean = SIMD2<Double>(cos(0.35), sin(0.35))
        let ground = continents.map { spot -> Double in
            let dx = x - spot.x
            let dy = y - spot.y
            let along: Double = dx * lean.x + dy * lean.y
            let aside: Double = dy * lean.x - dx * lean.y
            let u: Double = along / spot.w
            let v: Double = aside / spot.h
            return (1 - hypot(u, v)) * 4 + 0.5
        }.max() ?? 0
        return sea.mixed(with: land, min(1, max(0, ground)))
    }
}

enum AvatarFurMask {
    static let layers = 4
    static let strandsAcross = 32
    static let strandsDown = 24
    static let strandSide = 4

    static func alpha() -> (width: Int, height: Int, bytes: [UInt8]) {
        let width = strandsAcross * strandSide
        let band = strandsDown * strandSide
        var bytes = [UInt8](repeating: 0, count: width * band * layers)
        var random = AvatarRandom(seed: 11)
        for row in 0 ..< strandsDown {
            for column in 0 ..< strandsAcross {
                let x = (Double(column) + random.next()) * Double(strandSide)
                let y = (Double(row) + random.next()) * Double(strandSide)
                let tall = 0.55 + 0.45 * random.next()
                for layer in 0 ..< layers {
                    let height = Double(layer + 1) / Double(layers)
                    let radius = 0.82 * (1 - pow(min(1, height / tall), 1.8)) * Double(strandSide)
                    guard radius > 0.3 else { continue }
                    let reach = Int(radius.rounded(.up)) + 1
                    for dy in -reach ... reach {
                        let py = Int(y) + dy
                        guard py >= 0, py < band else { continue }
                        for dx in -reach ... reach {
                            let px = Int(x) + dx
                            let away = hypot(Double(px) + 0.5 - x, Double(py) + 0.5 - y)
                            let cover = min(1, max(0, radius - away + 0.5))
                            let at = (layer * band + py) * width + (px + width) % width
                            bytes[at] = max(bytes[at], UInt8(cover * 255))
                        }
                    }
                }
            }
        }
        return (width, band * layers, bytes)
    }

    static func image() -> CGImage? {
        let mask = alpha()
        guard let context = AvatarPainter.context(width: mask.width, height: mask.height), let data = context.data else { return nil }
        let row = context.bytesPerRow
        let pixels = data.bindMemory(to: UInt8.self, capacity: row * mask.height)
        for y in 0 ..< mask.height {
            for x in 0 ..< mask.width {
                for channel in 0 ..< 4 { pixels[y * row + x * 4 + channel] = mask.bytes[y * mask.width + x] }
            }
        }
        return context.makeImage()
    }
}

final class AvatarCourier {
    private let bee = SCNNode()
    private let squish = SCNNode()
    private let torso = SCNNode()
    private let head = SCNNode()
    private let eyes = SCNNode()
    private var laughingEyes = SCNNode()
    private var smile = SCNNode()
    private var mouth = SCNNode()
    private var feelers: [SCNNode] = []
    private var wings: [(side: Float, ghost: Bool, hinge: SCNNode, sheet: SCNNode)] = []
    private let gift = SCNNode()
    private let props = SCNNode()
    private let toolkit: AvatarToolkit
    private var held: (thing: AvatarThing, toy: AvatarToy)?
    private var made: [String: SCNNode] = [:]
    private(set) var isOut = false

    private let plush = AvatarScene.glaze(roughness: 0.62, coat: 0.18, coatRoughness: 0.5)
    private let flat = SCNMaterial()
    private let gauze = SCNMaterial()
    private let coat = SCNMaterial()
    private let fluff = SCNMaterial()

    init(in root: SCNNode) {
        toolkit = AvatarToolkit(plush: plush, fluff: fluff)
        prepareMaterials()
        for node in [bee, gift, props] { root.addChildNode(node) }
        bee.addChildNode(squish)
        squish.addChildNode(torso)
        squish.addChildNode(head)
        buildTorso()
        buildWings()
        buildHead()
        bee.isHidden = true
        gift.isHidden = true
    }

    var carried: AvatarThing? { held?.thing }

    private func prepareMaterials() {
        flat.lightingModel = .constant
        gauze.lightingModel = .constant
        gauze.isDoubleSided = true
        gauze.writesToDepthBuffer = false
        gauze.blendMode = .alpha
        let mask = AvatarFurMask.image()
        for material in [coat, fluff] {
            material.lightingModel = .physicallyBased
            material.metalness.contents = 0
            material.roughness.contents = 0.85
            material.transparent.contents = mask
            material.transparent.wrapS = .repeat
            material.transparent.wrapT = .clamp
            material.transparent.mipFilter = .linear
            material.transparencyMode = .aOne
            material.blendMode = .alpha
            material.writesToDepthBuffer = false
        }
        fluff.emission.contents = AvatarRGB(0xFF9C00).cg()
        fluff.emission.intensity = 0.28
        for material in [plush, flat, gauze, coat, fluff] { material.diffuse.contents = AvatarLook.paper.cg() }
    }

    private func part(_ material: SCNMaterial, order: Int = 0, _ build: (inout AvatarMesh) -> Void) -> SCNNode {
        var mesh = AvatarMesh()
        build(&mesh)
        return AvatarScene.part(mesh, material, order: order)
    }

    private func buildTorso() {
        torso.addChildNode(part(plush) { mesh in
            let bands = AvatarCourierLook.bands.map { AvatarMesh.Band(from: $0.from, to: $0.to, rings: 3, color: $0.color) }
            mesh.ball(SIMD3(0.43, 0.35, 0.35), at: SIMD3(-0.16, 0, 0), axis: .along, around: 26, bands: bands)
            mesh.ball(SIMD3(0.15, 0.335, 0.335), at: SIMD3(0.08, 0.05, 0), axis: .along, around: 24, down: 10, color: AvatarCourierLook.cream)
            for x: Float in [-0.24, -0.02] {
                mesh.ball(SIMD3(repeating: 0.075), at: SIMD3(x, -0.33, 0.12), around: 10, down: 7, color: AvatarCourierLook.brown)
            }
        })
        torso.addChildNode(part(coat, order: 7) { mesh in
            let layers = AvatarFurMask.layers
            mesh.fur(SIMD3(0.43, 0.35, 0.35), at: SIMD3(-0.16, 0, 0), axis: .along, around: 18, down: 24, .init(layers: layers, length: 0.055, sag: 0.03, combs: 2), color: AvatarCourierLook.coat)
            mesh.fur(SIMD3(0.15, 0.335, 0.335), at: SIMD3(0.08, 0.05, 0), axis: .along, around: 18, down: 7, .init(layers: layers, length: 0.07, sag: 0, combs: 2)) { _ in AvatarCourierLook.ruff }
        })
    }

    private func buildWings() {
        for side: Float in [-1, 1] {
            for ghost in [false, true] {
                let sheet = part(gauze, order: ghost ? 9 : 8) { mesh in
                    let outline = AvatarMesh.curve(.zero, SIMD2(-0.2, 0.1), SIMD2(-0.3, 0.5), SIMD2(-0.08, 0.62), pieces: 9)
                        + AvatarMesh.curve(SIMD2(-0.08, 0.62), SIMD2(0.14, 0.72), SIMD2(0.26, 0.42), SIMD2(0.18, 0.2), pieces: 9)
                        + AvatarMesh.curve(SIMD2(0.18, 0.2), SIMD2(0.14, 0.08), SIMD2(0.06, 0.02), .zero, pieces: 5)
                    mesh.foil(outline, from: SIMD2(-0.01, 0.36), color: AvatarCourierLook.wing)
                    guard !ghost else { return }
                    for (x, y): (Float, Float) in [(-0.17, 0.6), (-0.01, 0.67), (0.14, 0.53)] {
                        let vein = AvatarMesh.curve(SIMD2(0, 0.01), SIMD2(x * 0.7, 0.18), SIMD2(x, 0.3), SIMD2(x * 0.9, y * 0.92), pieces: 8)
                        let left = vein.map { $0 - SIMD2(0.007, 0) }
                        let right = vein.reversed().map { $0 + SIMD2(0.007, 0) }
                        mesh.foil(left + right, from: vein[4], z: 0.002) { _ in AvatarCourierLook.vein }
                    }
                }
                sheet.opacity = ghost ? 0.26 : 0.82
                let hinge = SCNNode()
                hinge.simdPosition = SIMD3(-0.12, 0.29, side * 0.1)
                hinge.addChildNode(sheet)
                torso.addChildNode(hinge)
                wings.append((side, ghost, hinge, sheet))
            }
        }
    }

    private func buildHead() {
        head.addChildNode(part(plush) { mesh in
            mesh.ball(SIMD3(repeating: 0.375), around: 26, down: 18, color: AvatarCourierLook.brown)
            mesh.ball(SIMD3(0.33, 0.29, 0.2), at: SIMD3(0, -0.035, 0.26), around: 28, down: 20, color: AvatarCourierLook.face)
            for side: Float in [-1, 1] {
                var cheek = AvatarMesh()
                cheek.ball(SIMD3(0.058, 0.036, 0.012), around: 12, down: 8, color: AvatarCourierLook.cheek)
                mesh.merge(cheek, at: SIMD3(side * 0.232, -0.12, 0.395), turned: SIMD3(0, side * 0.55, 0))
            }
        })
        head.addChildNode(part(coat, order: 7) { mesh in
            mesh.fur(SIMD3(repeating: 0.36), around: 20, down: 10, .init(layers: AvatarFurMask.layers, length: 0.045, sag: 0.03, combs: 2)) { _ in AvatarCourierLook.hair }
        })
        eyes.simdPosition = SIMD3(0, 0, 0.432)
        eyes.addChildNode(part(flat) { mesh in
            for side: Float in [-1, 1] {
                let x = side * 0.142
                mesh.ball(SIMD3(0.079, 0.1, 0.036), at: SIMD3(x, 0, 0), around: 18, down: 12, color: AvatarCourierLook.ink)
                mesh.ball(SIMD3(0.056, 0.05, 0.02), at: SIMD3(x, -0.036, 0.02), around: 14, down: 8, color: AvatarCourierLook.glint)
                mesh.ball(SIMD3(repeating: 0.03), at: SIMD3(x + 0.024, 0.042, 0.03), around: 10, down: 7, color: AvatarLook.paper)
                mesh.ball(SIMD3(repeating: 0.011), at: SIMD3(x - 0.02, -0.03, 0.033), around: 6, down: 5, color: AvatarLook.paper)
            }
        })
        head.addChildNode(eyes)
        laughingEyes = part(flat) { mesh in
            for side: Float in [-1, 1] {
                mesh.tube(AvatarMesh.arc(radius: 0.056, at: SIMD3(side * 0.142, -0.02, 0.45), from: .pi, to: 0, pieces: 12), radius: 0.0165, around: 7, color: AvatarCourierLook.ink)
            }
        }
        smile = part(flat) { mesh in
            mesh.tube(AvatarMesh.arc(radius: 0.045, at: SIMD3(0, -0.105, 0.45), from: -.pi, to: 0, pieces: 10), radius: 0.013, around: 7, color: AvatarCourierLook.ink)
        }
        mouth = part(flat) { mesh in
            mesh.ball(SIMD3(0.05, 0.052, 0.02), around: 14, down: 10, color: AvatarCourierLook.mouth)
        }
        mouth.simdPosition = SIMD3(0, -0.135, 0.437)
        for node in [laughingEyes, smile, mouth] { head.addChildNode(node) }
        for side: Float in [-1, 1] {
            let feeler = part(plush) { mesh in
                let bend = AvatarMesh.curve(.zero, SIMD2(side * 0.01, 0.08), SIMD2(side * 0.03, 0.17), SIMD2(side * 0.13, 0.25), pieces: 8) + [SIMD2(side * 0.13, 0.25)]
                mesh.tube(bend.map { SIMD3($0.x, $0.y, 0) }, radius: 0.021, around: 7, color: AvatarCourierLook.brown)
                mesh.ball(SIMD3(repeating: 0.056), at: SIMD3(side * 0.14, 0.27, 0), around: 12, down: 8, color: AvatarCourierLook.brown)
            }
            feeler.simdPosition = SIMD3(side * 0.11, 0.32, 0.06)
            head.addChildNode(feeler)
            feelers.append(feeler)
        }
    }

    private static func float(_ point: AvatarPoint) -> SIMD3<Float> {
        SIMD3(Float(point.x), Float(point.y), Float(point.z))
    }

    func apply(_ errand: AvatarErrandPose?) {
        isOut = errand != nil
        bee.isHidden = errand == nil
        gift.isHidden = errand?.gift == nil
        if let pose = errand?.bee { show(pose) }
        if let pose = errand?.gift { show(pose) }
        show(errand?.props ?? AvatarPropsPose())
        if errand == nil { letGo() }
    }

    private func letGo() {
        held?.toy.node.removeFromParentNode()
        held = nil
    }

    private func show(_ pose: AvatarBeePose) {
        bee.isHidden = pose.scale <= 0.01
        bee.simdPosition = Self.float(pose.position)
        bee.simdScale = SIMD3(repeating: Float(pose.scale))
        bee.turn(SIMD3(0, 0, Float(pose.roll)))
        squish.simdScale = Self.float(pose.squish)
        torso.turn(SIMD3(0, Float(pose.yaw), 0))
        head.simdPosition = Self.float(pose.head)
        head.turn(Self.float(pose.headRotation))
        let buzz = Float(pose.buzz)
        for wing in wings {
            let beat = Float(wing.ghost ? -pose.flap : pose.flap)
            let open: Float = wing.side < 0 ? 0.62 : -0.12
            let folded = 1.35 - 0.18 * wing.side
            wing.hinge.isHidden = wing.ghost && buzz <= 0.3
            wing.hinge.turn(SIMD3(wing.side * (0.35 + 0.25 * buzz) + 0.3 * beat * buzz, 0, folded + (open + 0.42 * beat - folded) * buzz))
            wing.sheet.simdScale = SIMD3(1.12 + (wing.ghost ? 0.3 * buzz : 0), 1.08, 1)
        }
        feelers[0].turn(SIMD3(0, 0, Float(pose.feelers.left)))
        feelers[1].turn(SIMD3(0, 0, Float(pose.feelers.right)))
        eyes.isHidden = pose.laughs
        eyes.simdScale = SIMD3(1, Float(pose.lid), 1)
        laughingEyes.isHidden = !pose.laughs
        let gapes = pose.mouth >= 0.4
        smile.isHidden = gapes
        mouth.isHidden = !gapes
        mouth.simdScale = SIMD3(1, Float(max(0.01, pose.mouth)), 1)
    }

    private func show(_ pose: AvatarGiftPose) {
        gift.simdPosition = Self.float(pose.position)
        gift.turn(Self.float(pose.rotation))
        gift.simdScale = Self.float(pose.scale)
        if held?.thing != pose.step.thing {
            letGo()
            let toy = toolkit.make(pose.step.thing)
            gift.addChildNode(toy.node)
            held = (pose.step.thing, toy)
        }
        held?.toy.show(pose.state)
    }

    private func show(_ pose: AvatarPropsPose) {
        place("lens", pose.lens, toolkit.lens)
        place("pen", pose.pen, toolkit.pen)
        place("stamp", pose.stamp, toolkit.stamp)
        place("back", pose.back, toolkit.back)
        for index in 0 ..< 3 { place("gust\(index)", pose.gusts.indices.contains(index) ? pose.gusts[index] : nil) { self.toolkit.gust(index) } }
        place("halo", pose.halo?.pose, Self.halo)?.opacity = CGFloat(pose.halo?.opacity ?? 1)
        place("sparks", pose.sparks?.pose, toolkit.sparks)?.opacity = CGFloat(pose.sparks?.opacity ?? 1)
    }

    @discardableResult
    private func place(_ name: String, _ pose: AvatarPropPose?, _ make: () -> SCNNode) -> SCNNode? {
        guard let pose else {
            made.removeValue(forKey: name)?.removeFromParentNode()
            return nil
        }
        let node = made[name] ?? make()
        if made[name] == nil {
            made[name] = node
            props.addChildNode(node)
        }
        node.simdPosition = Self.float(pose.position)
        node.simdScale = Self.float(pose.scale)
        node.turn(SIMD3(0, 0, Float(pose.roll)))
        return node
    }

    private static func halo() -> SCNNode {
        AvatarScene.glowPlane(AvatarPainter.spot(side: 128, stops: [(AvatarRGB(0xFFFFEB), 1, 0), (AvatarRGB(0xFFF4BE), 0.7, 0.45), (AvatarRGB(0xFFEC96), 0, 1)], inner: 6.0 / 64), size: 1.9, z: 0, order: 1).0
    }
}
#endif
