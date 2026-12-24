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
    static let string = AvatarRGB(0x8A5A2C)
    static let sea = AvatarRGB(0x39A5EA)
    static let land = AvatarRGB(0x79CF58)
    static let continents: [(x: Double, y: Double, w: Double, h: Double)] = [
        (60, 78, 46, 32), (92, 128, 24, 40), (104, 182, 20, 32), (236, 74, 46, 26), (262, 140, 34, 46),
        (352, 78, 66, 36), (388, 122, 34, 22), (430, 184, 32, 20), (160, 36, 20, 12),
    ]
    static let pollenCore = AvatarRGB(0xFFB21C)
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
        let ground = continents.map { spot -> Double in
            let dx = x - spot.x
            let dy = y - spot.y
            let u = (dx * cos(0.35) + dy * sin(0.35)) / spot.w
            let v = (dy * cos(0.35) - dx * sin(0.35)) / spot.h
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
    private var gifts: [AvatarCargo: SCNNode] = [:]
    private var string = SCNNode()
    private var globe = SCNNode()
    private var clouds = SCNNode()
    private var flap = SCNNode()
    private var letter = SCNNode()
    private var lines: [SCNNode] = []
    private var puffs: [(node: SCNNode, angle: Double, speed: Double, size: Double)] = []
    private(set) var isOut = false
    private(set) var triangles = 0

    private let plush = AvatarScene.glaze(roughness: 0.62, coat: 0.18, coatRoughness: 0.5)
    private let paper = AvatarScene.glaze(roughness: 0.6, coat: 0.2, coatRoughness: 0.3)
    private let glossy = AvatarScene.glaze(roughness: 0.32, coat: 0.9, coatRoughness: 0.12)
    private let flat = SCNMaterial()
    private let gauze = SCNMaterial()
    private let coat = SCNMaterial()
    private let fluff = SCNMaterial()

    init(in root: SCNNode) {
        prepareMaterials()
        root.addChildNode(bee)
        root.addChildNode(gift)
        bee.addChildNode(squish)
        squish.addChildNode(torso)
        squish.addChildNode(head)
        buildTorso()
        buildWings()
        buildHead()
        buildGlobe()
        buildMail()
        buildFile()
        buildPollen()
        buildString()
        bee.isHidden = true
        gift.isHidden = true
    }

    private func prepareMaterials() {
        paper.emission.contents = AvatarLook.paper.cg()
        paper.emission.intensity = 0.03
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
        for material in [plush, paper, glossy, flat, gauze, coat, fluff] { material.diffuse.contents = AvatarLook.paper.cg() }
    }

    private func part(_ material: SCNMaterial, order: Int = 0, _ build: (inout AvatarMesh) -> Void) -> SCNNode {
        var mesh = AvatarMesh()
        build(&mesh)
        triangles += mesh.triangles
        let textured = material === coat || material === fluff
        let geometry = AvatarScene.mesh(points: mesh.points, colors: mesh.colors, uvs: textured ? mesh.uvs : nil, normals: mesh.normals, indices: mesh.indices)
        geometry.materials = [material]
        let node = SCNNode(geometry: geometry)
        node.castsShadow = false
        node.renderingOrder = order
        return node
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
                    mesh.sheet(outline, from: SIMD2(-0.01, 0.36), color: AvatarCourierLook.wing)
                    guard !ghost else { return }
                    for (x, y): (Float, Float) in [(-0.17, 0.6), (-0.01, 0.67), (0.14, 0.53)] {
                        let vein = AvatarMesh.curve(SIMD2(0, 0.01), SIMD2(x * 0.7, 0.18), SIMD2(x, 0.3), SIMD2(x * 0.9, y * 0.92), pieces: 8)
                        let left = vein.map { $0 - SIMD2(0.007, 0) }
                        let right = vein.reversed().map { $0 + SIMD2(0.007, 0) }
                        mesh.sheet(left + right, from: vein[4], z: 0.002) { _ in AvatarCourierLook.vein }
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
                mesh.merge(cheek, at: SIMD3(side * 0.232, -0.12, 0.395), turned: side * 0.55)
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

    private func carried(_ cargo: AvatarCargo) -> SCNNode {
        let node = SCNNode()
        node.isHidden = true
        gift.addChildNode(node)
        gifts[cargo] = node
        return node
    }

    private func buildGlobe() {
        let holder = carried(.web)
        holder.simdEulerAngles = SIMD3(0, 0, -0.36)
        globe = part(glossy) { $0.painted(0.36, around: 48, down: 30, color: AvatarCourierLook.globe) }
        clouds = part(paper) { mesh in
            for (angle, up): (Float, Float) in [(0.5, 0.35), (2.7, -0.1), (4.6, 0.25)] {
                var cloud = AvatarMesh()
                for (x, y, size): (Float, Float, Float) in [(-0.075, 0, 0.055), (0, 0.018, 0.075), (0.08, 0, 0.05)] {
                    cloud.ball(SIMD3(size, size, size * 0.6), at: SIMD3(x, y, 0), around: 10, down: 7, color: AvatarLook.paper)
                }
                mesh.merge(cloud, at: SIMD3(sin(angle) * cos(up), sin(up), cos(angle) * cos(up)) * 0.405, turned: angle)
            }
        }
        holder.addChildNode(globe)
        holder.addChildNode(clouds)
    }

    private func buildMail() {
        let holder = carried(.mail)
        let w: Float = 0.43
        let h: Float = 0.29
        holder.addChildNode(part(paper) { mesh in
            mesh.plate(AvatarMesh.card(width: 0.86, height: 0.58, corner: 0.06), from: .zero, depth: 0.02, at: SIMD3(0, 0, -0.05), color: AvatarRGB(0xF3CF94))
        })
        letter = part(paper) { mesh in
            mesh.plate(AvatarMesh.card(width: 0.74, height: 0.534, corner: 0.04), from: .zero, depth: 0.012, color: AvatarLook.paper)
            for (x, y, width): (Float, Float, Float) in [(0, 0.13, 0.5), (-0.08, 0.03, 0.34)] {
                mesh.plate(AvatarMesh.card(width: width, height: 0.045, corner: 0.02, pieces: 2), from: .zero, depth: 0.004, at: SIMD3(x, y, 0.022), color: AvatarRGB(0xE59A6F), bevel: 0.004)
            }
        }
        holder.addChildNode(letter)
        holder.addChildNode(part(paper) { mesh in
            let pocket: [SIMD2<Float>] = [SIMD2(-w, h - 0.05), SIMD2(-w, -h + 0.06), SIMD2(-w + 0.018, -h + 0.018), SIMD2(-w + 0.06, -h), SIMD2(w - 0.06, -h), SIMD2(w - 0.018, -h + 0.018), SIMD2(w, -h + 0.06), SIMD2(w, h - 0.05), SIMD2(0, -0.05)]
            mesh.plate(pocket, from: SIMD2(0, -0.17), depth: 0.014, at: SIMD3(0, 0, 0.014), color: AvatarRGB(0xFFF2D8), bevel: 0.008)
        })
        flap = part(paper) { mesh in
            let lid: [SIMD2<Float>] = [SIMD2(w - 0.02, 0), SIMD2(-w + 0.02, 0), SIMD2(-0.24, -0.16), SIMD2(-0.13, -0.26), SIMD2(-0.05, -0.32), SIMD2(0, -0.335), SIMD2(0.05, -0.32), SIMD2(0.13, -0.26), SIMD2(0.24, -0.16)]
            mesh.plate(lid, from: SIMD2(0, -0.12), depth: 0.012, color: AvatarRGB(0xFFE2B0), bevel: 0.008)
            mesh.ball(SIMD3(0.085, 0.085, 0.035), at: SIMD3(0, -0.29, 0.025), around: 16, down: 10, color: AvatarRGB(0xF0533C))
        }
        holder.addChildNode(flap)
    }

    private func buildFile() {
        let holder = carried(.file)
        holder.addChildNode(part(paper) { mesh in
            let w: Float = 0.32
            let h: Float = 0.4
            let fold: Float = 0.17
            let sheet: [SIMD2<Float>] = [SIMD2(-w, -h + 0.05), SIMD2(-w + 0.015, -h + 0.015), SIMD2(-w + 0.05, -h), SIMD2(w - 0.05, -h), SIMD2(w - 0.015, -h + 0.015), SIMD2(w, -h + 0.05), SIMD2(w, h - fold), SIMD2(w - fold, h), SIMD2(-w + 0.05, h), SIMD2(-w + 0.015, h - 0.015), SIMD2(-w, h - 0.05)]
            mesh.plate(sheet.map { $0 * SIMD2(1.045, 1.036) }, from: .zero, depth: 0.012, at: SIMD3(0, 0, -0.03), color: AvatarRGB(0xE9C58D))
            mesh.plate(sheet, from: .zero, depth: 0.02, color: AvatarRGB(0xFFFDF6))
            let corner: [SIMD2<Float>] = [SIMD2(w - fold, h), SIMD2(w - fold + 0.012, h - fold + 0.02), SIMD2(w, h - fold)]
            mesh.plate(corner, from: SIMD2(w - fold * 0.65, h - fold * 0.65), depth: 0.012, at: SIMD3(0, 0, 0.03), color: AvatarRGB(0xF2CF96), bevel: 0.004)
            mesh.plate(AvatarMesh.card(width: 0.28, height: 0.085, corner: 0.035, pieces: 3), from: .zero, depth: 0.008, at: SIMD3(-0.09, 0.2, 0.034), color: AvatarRGB(0x4FA257), bevel: 0.004)
        })
        lines = [(0.045, 0.46), (-0.075, 0.46), (-0.195, 0.32)].map { (y: Float, width: Float) in
            let line = part(paper) { mesh in
                mesh.plate(AvatarMesh.card(width: width, height: 0.055, corner: 0.023, pieces: 2), from: .zero, depth: 0.008, at: SIMD3(width / 2, 0, 0), color: AvatarRGB(0xC99A62), bevel: 0.004)
            }
            line.simdPosition = SIMD3(-0.23, y, 0.034)
            holder.addChildNode(line)
            return line
        }
    }

    private func buildPollen() {
        let holder = carried(.pollen)
        holder.addChildNode(part(plush) { $0.ball(SIMD3(repeating: 0.27), around: 20, down: 14, color: AvatarCourierLook.pollenCore) })
        holder.addChildNode(part(fluff, order: 7) { mesh in
            mesh.fur(SIMD3(repeating: 0.27), around: 20, down: 12, .init(layers: AvatarFurMask.layers, length: 0.1, sag: 0, combs: 1)) { _ in AvatarCourierLook.pollenFluff }
        })
        for index in 0 ..< 9 {
            let grain = part(plush) { $0.ball(SIMD3(repeating: 1), around: 8, down: 6, color: index % 2 == 1 ? AvatarCourierLook.pollenFluff : AvatarCourierLook.pollenCore) }
            grain.isHidden = true
            gift.parent?.addChildNode(grain)
            let turn = Double(index)
            puffs.append((grain, turn / 9 * Double.pi * 2 + 0.3, 0.75 + 0.45 * abs(sin(turn * 5.3)), 0.03 + 0.03 * abs(sin(turn * 2.7))))
        }
    }

    private func buildString() {
        string = part(plush) { $0.tube([SIMD3(0, -0.5, 0), SIMD3(0, 0.5, 0)], radius: 0.013, around: 6, color: AvatarCourierLook.string) }
        gift.addChildNode(string)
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
        for puff in puffs {
            puff.node.isHidden = errand?.puff == nil
            guard let time = errand?.puff else { continue }
            let flown = 1 - exp(-time * 4)
            puff.node.simdPosition = Self.float(AvatarErrand.rest + AvatarPoint(
                cos(puff.angle) * puff.speed * flown * 0.8,
                0.2 + abs(sin(puff.angle)) * puff.speed * flown * 0.7 - 0.5 * time * time,
                0.2
            ))
            puff.node.simdScale = SIMD3(repeating: Float(puff.size * min(1, (0.9 - time) * 4)))
        }
    }

    private func show(_ pose: AvatarBeePose) {
        bee.isHidden = pose.scale <= 0.01
        bee.simdPosition = Self.float(pose.position)
        bee.simdScale = SIMD3(repeating: Float(pose.scale))
        bee.simdEulerAngles = SIMD3(0, 0, Float(pose.roll))
        squish.simdScale = Self.float(pose.squish)
        torso.simdEulerAngles = SIMD3(0, Float(pose.yaw), 0)
        head.simdPosition = Self.float(pose.head)
        head.simdEulerAngles = Self.float(pose.headRotation)
        let buzz = Float(pose.buzz)
        for wing in wings {
            let beat = Float(wing.ghost ? -pose.flap : pose.flap)
            let open: Float = wing.side < 0 ? 0.62 : -0.12
            let folded = 1.35 - 0.18 * wing.side
            wing.hinge.isHidden = wing.ghost && buzz <= 0.3
            wing.hinge.simdEulerAngles = SIMD3(wing.side * (0.35 + 0.25 * buzz) + 0.3 * beat * buzz, 0, folded + (open + 0.42 * beat - folded) * buzz)
            wing.sheet.simdScale = SIMD3(1.12 + (wing.ghost ? 0.3 * buzz : 0), 1.08, 1)
        }
        feelers[0].simdEulerAngles = SIMD3(0, 0, Float(pose.feelers.left))
        feelers[1].simdEulerAngles = SIMD3(0, 0, Float(pose.feelers.right))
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
        gift.simdEulerAngles = Self.float(pose.rotation)
        gift.simdScale = Self.float(pose.scale)
        for (cargo, node) in gifts { node.isHidden = cargo != pose.cargo }
        string.isHidden = pose.string <= 0.01
        string.simdScale = SIMD3(1, Float(max(0.01, pose.string)), 1)
        string.simdPosition = SIMD3(0, Float(pose.cargo.hang + pose.string / 2 - 0.02), 0)
        let u = pose.opened
        switch pose.cargo {
        case .web:
            let whirl = 9 * AvatarMotion.ease(u / 0.75)
            globe.simdEulerAngles = SIMD3(0, Float(pose.time * 0.9 + whirl), 0)
            clouds.simdEulerAngles = SIMD3(0, Float(pose.time * 0.5 + whirl * 0.6), 0)
        case .mail:
            let open = AvatarErrand.span(u, 0.06, 0.3) * (1 - AvatarErrand.span(u, 0.84, 0.97))
            let rise = AvatarErrand.clamp((u - 0.24) / 0.2)
            let out = AvatarMotion.ease(rise) * (1 + 0.18 * sin(rise * Double.pi)) * (1 - AvatarErrand.span(u, 0.74, 0.88))
            flap.simdEulerAngles = SIMD3(Float(-open * 2.85), 0, 0)
            flap.simdPosition = SIMD3(0, 0.27, Float(AvatarErrand.mix(0.04, -0.04, open)))
            letter.simdPosition = SIMD3(0, Float(0.36 * out), -0.018)
        case .file:
            for (index, line) in lines.enumerated() {
                let written = AvatarMotion.ease((u - 0.12 - Double(index) * 0.17) / 0.17)
                line.isHidden = written < 0.02
                line.simdScale = SIMD3(Float(max(0.02, written)), 1, 1)
            }
            gifts[.file]?.simdEulerAngles = SIMD3(0, 0, u > 0.1 && u < 0.66 ? Float(0.035 * sin(u * 62)) : 0)
        case .pollen:
            let shake = u > 0.05 && u < 0.7 ? 0.1 * sin(u * 44) * (1 - u) : 0
            gifts[.pollen]?.simdScale = SIMD3(Float(1 + shake), Float(1 - shake), 1)
        }
    }
}
#endif
