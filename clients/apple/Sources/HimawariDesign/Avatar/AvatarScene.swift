#if os(iOS) || os(macOS)
import CoreGraphics
import Foundation
import SceneKit
import simd

final class AvatarScene {
    let scene = SCNScene()
    let camera = SCNNode()
    private let root = SCNNode()
    private let body = SCNNode()
    private let frontRing = SCNNode()
    private let backRing = SCNNode()
    private let head = SCNNode()
    private let headMesh = SCNNode()
    private let nose = SCNNode()
    private let faceMaterial = SCNMaterial()
    private let symbolMaterial = SCNMaterial()
    private let symbol = SCNNode()
    private var sunRays = SCNNode()
    private var halo = SCNNode()
    private var haloMaterial = SCNMaterial()
    private var ripples: [SCNNode] = []
    private var motes: [SCNNode] = []
    private var sunMotes: [SCNNode] = []
    private var petals: [(node: SCNNode, twist: Float)] = []
    private var backPetals: [(node: SCNNode, twist: Float)] = []
    private var courier: AvatarCourier?
    private let rim = SCNLight()
    private var eyes: [(side: Double, holder: SCNNode, scaler: SCNNode)] = []
    private let faceSide: Int
    private let symbolSide: Int
    private let shadowSide: Int
    private var faces: [AvatarFeatures: CGImage] = [:]
    private var shownFace: AvatarFeatures?
    private var shownSymbol: (mood: AvatarMood, frame: Int)?
    private var tintedFor: AvatarMood?
    private(set) var facePaints = 0
    private(set) var faceChanges = 0
    static let faceSteps = 24.0
    static let symbolFramesPerSecond = 15.0
    static let keptFaces = 96
    static let symbolSpot = SIMD3<Float>(1.06, 1.06, 1.4)
    static let symbolSize: CGFloat = 1.05
    static let fieldOfView = 30.0
    static let cameraDistance: Float = 9.3
    static let symbolSharpness = 1.5
    static let rimGlow = 1.6
    static let rimGlowAtWork = 2.6

    static func symbolSide(pixels: Int) -> Int {
        let depth = Double(cameraDistance - symbolSpot.z)
        let seen = 2 * depth * tan(fieldOfView / 2 * Double.pi / 180)
        let shown = Double(pixels) * Double(symbolSize) / seen
        return max(48, min(256, Int((shown * symbolSharpness).rounded(.up))))
    }

    init(pixels: Int) {
        faceSide = max(128, min(256, pixels * 3 / 2))
        symbolSide = Self.symbolSide(pixels: pixels)
        shadowSide = max(256, min(512, pixels * 4))
        Self.committing(build)
    }

    private static func committing(_ changes: () -> Void) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = 0
        changes()
        SCNTransaction.commit()
    }

    private func build() {
        scene.background.contents = nil
        scene.lightingEnvironment.contents = Self.environment()
        scene.lightingEnvironment.intensity = 0.35
        buildCamera()
        buildLights()
        scene.rootNode.addChildNode(root)
        root.addChildNode(body)
        body.addChildNode(backRing)
        body.addChildNode(frontRing)
        body.addChildNode(head)
        head.position = SCNVector3(0, 0, 0.36)
        buildPetals()
        buildDisc()
        buildHead()
        buildNose()
        buildEyes()
        buildLight()
        buildSymbol()
    }

    private func buildCamera() {
        let lens = SCNCamera()
        lens.fieldOfView = Self.fieldOfView
        lens.projectionDirection = .vertical
        lens.zNear = 0.1
        lens.zFar = 50
        lens.wantsHDR = true
        lens.wantsExposureAdaptation = false
        lens.bloomIntensity = 0
        camera.camera = lens
        camera.simdPosition = SIMD3(0, 0, Self.cameraDistance)
        scene.rootNode.addChildNode(camera)
    }

    static let lumensPerThreeUnit = 1000 / Double.pi

    private func buildLights() {
        let ground = SCNLight()
        ground.type = .ambient
        ground.color = AvatarRGB(0x6A4424).cg()
        ground.intensity = 0.75 * Self.lumensPerThreeUnit
        let groundNode = SCNNode()
        groundNode.light = ground
        scene.rootNode.addChildNode(groundNode)
        let sky = SCNLight()
        sky.type = .directional
        sky.color = AvatarRGB(0xFFF6E6).cg()
        sky.intensity = 0.75 * Self.lumensPerThreeUnit
        scene.rootNode.addChildNode(Self.aimed(sky, from: SIMD3(0, 1, 0.2)))
        let key = SCNLight()
        key.type = .directional
        key.color = AvatarRGB(0xFFF3DF).cg()
        key.intensity = 2.4 * Self.lumensPerThreeUnit
        key.castsShadow = true
        key.shadowMode = .forward
        key.shadowRadius = 5
        key.shadowSampleCount = 4
        key.shadowMapSize = CGSize(width: shadowSide, height: shadowSide)
        key.orthographicScale = 3
        key.shadowColor = AvatarRGB(0x3A1E08).cg(0.38)
        key.shadowBias = 0.02
        scene.rootNode.addChildNode(Self.aimed(key, from: SIMD3(-2.6, 3.4, 5.2)))
        rim.type = .directional
        rim.color = AvatarRGB(0xFFD9A0).cg()
        rim.intensity = Self.rimGlow * Self.lumensPerThreeUnit
        scene.rootNode.addChildNode(Self.aimed(rim, from: SIMD3(3.2, 1.6, -2.4)))
        let fill = SCNLight()
        fill.type = .directional
        fill.color = AvatarRGB(0xFFE9CF).cg()
        fill.intensity = 0.5 * Self.lumensPerThreeUnit
        scene.rootNode.addChildNode(Self.aimed(fill, from: SIMD3(2.5, -1.5, 4)))
    }

    private static func aimed(_ light: SCNLight, from position: SIMD3<Float>) -> SCNNode {
        let node = SCNNode()
        node.light = light
        node.simdPosition = position
        node.simdLook(at: .zero)
        return node
    }

    static func glaze(roughness: Double, coat: Double, coatRoughness: Double) -> SCNMaterial {
        let material = SCNMaterial()
        material.lightingModel = .physicallyBased
        material.metalness.contents = 0
        material.roughness.contents = roughness
        material.clearCoat.contents = coat
        material.clearCoatRoughness.contents = coatRoughness
        return material
    }

    private func buildPetals() {
        let petalSkin = Self.glaze(roughness: 0.4, coat: 0.4, coatRoughness: 0.3)
        let fronts = (0 ..< 3).map { v -> SCNGeometry in
            let d = Double(v)
            return Self.ray(length: 1.22 + d * 0.07, width: 0.3 - d * 0.02, cup: 0.1, puff: 0.05, curl: 0.06 + d * 0.04, seed: d + 1, colors: AvatarLook.frontPetals, shade: 1, material: petalSkin)
        }
        let backs = (0 ..< 2).map { v -> SCNGeometry in
            let d = Double(v)
            return Self.ray(length: 1.3 + d * 0.06, width: 0.29, cup: 0.08, puff: 0.04, curl: -0.04, seed: d + 5, colors: AvatarLook.backPetals, shade: AvatarLook.backShade, material: petalSkin)
        }
        let bract = Self.ray(length: 0.55, width: 0.2, cup: 0.06, puff: 0.04, curl: -0.06, seed: 9, colors: AvatarLook.bracts, shade: 1, material: Self.glaze(roughness: 0.55, coat: 0.3, coatRoughness: 0))
        let count = AvatarMotion.petalCount
        for index in 0 ..< count {
            let angle = Float(AvatarMotion.petalAngle(index))
            let holder = SCNNode()
            holder.simdEulerAngles = SIMD3(0, 0, angle)
            let pivot = SCNNode()
            pivot.simdPosition = SIMD3(0, 1.0, 0)
            let mesh = SCNNode(geometry: fronts[index % fronts.count])
            mesh.castsShadow = true
            pivot.addChildNode(mesh)
            holder.addChildNode(pivot)
            frontRing.addChildNode(holder)
            petals.append((pivot, Float(AvatarMotion.petalTwist(index))))
            let backHolder = SCNNode()
            backHolder.simdEulerAngles = SIMD3(0, 0, angle + .pi / Float(count))
            backHolder.simdPosition = SIMD3(0, 0, -0.16)
            let backPivot = SCNNode()
            backPivot.simdPosition = SIMD3(0, 0.96, 0)
            let backMesh = SCNNode(geometry: backs[index % backs.count])
            backMesh.castsShadow = false
            backPivot.addChildNode(backMesh)
            backHolder.addChildNode(backPivot)
            backRing.addChildNode(backHolder)
            backPetals.append((backPivot, Float(AvatarMotion.backTwist(index))))
        }
        for index in 0 ..< AvatarMotion.bractCount {
            let holder = SCNNode()
            holder.simdEulerAngles = SIMD3(0, 0, Float(index) / Float(AvatarMotion.bractCount) * .pi * 2 + 0.11)
            holder.simdPosition = SIMD3(0, 0, -0.34)
            let pivot = SCNNode()
            pivot.simdPosition = SIMD3(0, 1.02, 0)
            pivot.simdEulerAngles = SIMD3(-0.55, 0, 0)
            let mesh = SCNNode(geometry: bract)
            mesh.castsShadow = false
            pivot.addChildNode(mesh)
            holder.addChildNode(pivot)
            backRing.addChildNode(holder)
        }
    }

    static func ray(length: Double, width: Double, cup: Double, puff: Double, curl: Double, seed: Double, colors: [AvatarRGB], shade: Double, material: SCNMaterial) -> SCNGeometry {
        let columns = 16
        let rows = 30
        let wobble = sin(seed * 12.9898) * 0.5
        var points: [SIMD3<Float>] = []
        var tints: [SIMD4<Float>] = []
        for j in 0 ... rows {
            let t = Double(j) / Double(rows)
            let base = t < 0.08 ? 0.55 + t * 5.6 : 1
            let half = width * pow(sin(Double.pi * min(t * 0.9 + 0.1, 1)), 0.62) * (1 - 0.1 * t) * base
            for i in 0 ... columns {
                let u = Double(i) / Double(columns) * 2 - 1
                let bulge = puff * (1 - u * u) * sin(Double.pi * t)
                let ridge = 0.012 * cos(u * Double.pi * 2.5) * sin(Double.pi * min(t * 1.1, 1))
                let twist = wobble * 0.12 * u * t
                let edge = 0.04 * pow(abs(u), 4) * t
                let z = cup * u * u * (0.3 + t) + bulge + ridge + twist + edge + curl * t * t
                points.append(SIMD3(Float(u * half), Float(t * length), Float(z)))
                let color = AvatarLook.rayColor(colors, along: t, across: u, shade: shade)
                tints.append(SIMD4(Float(color.red), Float(color.green), Float(color.blue), 1))
            }
        }
        let geometry = mesh(points: points, colors: tints, indices: grid(columns: columns, rows: rows))
        let skin = material.copy() as? SCNMaterial ?? material
        skin.diffuse.contents = AvatarLook.paper.cg()
        skin.isDoubleSided = true
        geometry.materials = [skin]
        return geometry
    }

    static func grid(columns: Int, rows: Int) -> [UInt16] {
        var indices: [UInt16] = []
        for j in 0 ..< rows {
            for i in 0 ..< columns {
                let a = UInt16(j * (columns + 1) + i)
                let b = a + 1
                let c = a + UInt16(columns + 1)
                let d = c + 1
                indices += [a, c, b, b, c, d]
            }
        }
        return indices
    }

    static func normals(points: [SIMD3<Float>], indices: [UInt16]) -> [SIMD3<Float>] {
        var sums = [SIMD3<Float>](repeating: .zero, count: points.count)
        for triangle in stride(from: 0, to: indices.count, by: 3) {
            let (a, b, c) = (Int(indices[triangle]), Int(indices[triangle + 1]), Int(indices[triangle + 2]))
            let face = simd_cross(points[b] - points[a], points[c] - points[a])
            sums[a] += face
            sums[b] += face
            sums[c] += face
        }
        return sums.map { simd_length($0) > 0 ? simd_normalize($0) : SIMD3(0, 0, 1) }
    }

    static func mesh(points: [SIMD3<Float>], colors: [SIMD4<Float>]? = nil, uvs: [SIMD2<Float>]? = nil, normals: [SIMD3<Float>]? = nil, indices: [UInt16]) -> SCNGeometry {
        let normals = normals ?? Self.normals(points: points, indices: indices)
        var sources = [
            source(points, semantic: .vertex, components: 3),
            source(normals, semantic: .normal, components: 3),
        ]
        if let colors { sources.append(source(colors, semantic: .color, components: 4)) }
        if let uvs { sources.append(source(uvs, semantic: .texcoord, components: 2)) }
        let element = SCNGeometryElement(indices: indices, primitiveType: .triangles)
        return SCNGeometry(sources: sources, elements: [element])
    }

    private static func source<V>(_ values: [V], semantic: SCNGeometrySource.Semantic, components: Int) -> SCNGeometrySource {
        let stride = MemoryLayout<V>.stride
        let data = values.withUnsafeBufferPointer { Data(buffer: $0) }
        return SCNGeometrySource(
            data: data,
            semantic: semantic,
            vectorCount: values.count,
            usesFloatComponents: true,
            componentsPerVector: components,
            bytesPerComponent: MemoryLayout<Float>.size,
            dataOffset: 0,
            dataStride: stride
        )
    }

    static func puffed(_ point: SIMD3<Double>, grow: Double) -> SIMD3<Double> {
        var x = point.x / grow
        let y = point.y / grow
        var z = point.z / grow
        let cheek = exp(-((y + 0.3) * (y + 0.3)) / 0.06) * max(0, z)
        x *= 1 + 0.08 * cheek
        z *= 1 + 0.06 * cheek
        z *= 1 - 0.25 * max(0, -y - 0.55)
        return SIMD3(x * grow, y * grow, z * grow)
    }

    static func ball(radius: Double, around: Int, down: Int, half: Bool, puff: Bool, textured: Bool) -> SCNGeometry {
        var points: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        let sweep = half ? Double.pi : Double.pi * 2
        for j in 0 ... down {
            let theta = Double(j) / Double(down) * Double.pi
            for i in 0 ... around {
                let phi = Double(i) / Double(around) * sweep
                let raw = SIMD3(-radius * cos(phi) * sin(theta), radius * cos(theta), radius * sin(phi) * sin(theta))
                let point = puff ? puffed(raw, grow: radius) : raw
                points.append(SIMD3(Float(point.x), Float(point.y), Float(point.z)))
                uvs.append(SIMD2(Float((raw.x / radius + 1) / 2), Float(1 - (raw.y / radius + 1) / 2)))
            }
        }
        return mesh(points: points, uvs: textured ? uvs : nil, indices: grid(columns: around, rows: down))
    }

    private func buildDisc() {
        guard let seeds = AvatarPainter.seeds(side: 512) else { return }
        let geometry = Self.ball(radius: 1, around: 72, down: 40, half: false, puff: false, textured: true)
        let material = Self.glaze(roughness: 0.7, coat: 0.25, coatRoughness: 0.5)
        material.diffuse.contents = seeds
        material.normal.contents = AvatarPainter.bumps(from: seeds, strength: 3)
        geometry.materials = [material]
        let disc = SCNNode(geometry: geometry)
        let size = AvatarLook.headSize
        let grow = AvatarLook.discGrowth
        disc.simdScale = SIMD3(Float(size.x + grow), Float(size.y + grow), 0.36)
        disc.simdPosition = SIMD3(0, 0, 0.08)
        disc.castsShadow = true
        body.addChildNode(disc)
    }

    private func buildHead() {
        let size = AvatarLook.headSize
        let shape = Self.ball(radius: 1, around: 80, down: 60, half: false, puff: true, textured: false)
        let skin = Self.glaze(roughness: 0.52, coat: 0.35, coatRoughness: 0.32)
        skin.diffuse.contents = AvatarLook.dome.cg()
        skin.emission.contents = AvatarLook.domeGlow.cg()
        skin.emission.intensity = 0.05
        shape.materials = [skin]
        headMesh.geometry = shape
        headMesh.simdScale = SIMD3(Float(size.x), Float(size.y), Float(size.z))
        headMesh.castsShadow = true
        head.addChildNode(headMesh)
        let decal = SCNNode(geometry: Self.ball(radius: 1.004, around: 72, down: 54, half: true, puff: true, textured: true))
        faceMaterial.lightingModel = .physicallyBased
        faceMaterial.metalness.contents = 0
        faceMaterial.roughness.contents = 0.52
        faceMaterial.clearCoat.contents = 0.35
        faceMaterial.clearCoatRoughness.contents = 0.32
        faceMaterial.transparencyMode = .aOne
        faceMaterial.blendMode = .alpha
        faceMaterial.writesToDepthBuffer = false
        faceMaterial.diffuse.wrapS = .clamp
        faceMaterial.diffuse.wrapT = .clamp
        faceMaterial.diffuse.mipFilter = .linear
        decal.geometry?.materials = [faceMaterial]
        decal.renderingOrder = 2
        decal.castsShadow = false
        headMesh.addChildNode(decal)
    }

    private func buildNose() {
        let sphere = SCNSphere(radius: 1)
        sphere.segmentCount = 24
        let skin = Self.glaze(roughness: 0.45, coat: 0.4, coatRoughness: 0)
        skin.diffuse.contents = AvatarLook.nose.cg()
        skin.emission.contents = AvatarLook.noseGlow.cg()
        skin.emission.intensity = 0.08
        sphere.materials = [skin]
        nose.geometry = sphere
        nose.castsShadow = false
        head.addChildNode(nose)
    }

    private func buildEyes() {
        let ball = SCNSphere(radius: 1)
        ball.segmentCount = 40
        let dark = Self.glaze(roughness: 0.3, coat: 0.6, coatRoughness: 0.08)
        dark.diffuse.contents = AvatarLook.eye.cg()
        let iris = SCNMaterial()
        iris.lightingModel = .physicallyBased
        iris.metalness.contents = 0
        iris.roughness.contents = 0.85
        iris.diffuse.contents = AvatarPainter.iris(side: 256)
        iris.transparencyMode = .aOne
        iris.blendMode = .alpha
        iris.readsFromDepthBuffer = false
        iris.writesToDepthBuffer = false
        let shine = SCNMaterial()
        shine.lightingModel = .constant
        shine.diffuse.contents = AvatarLook.paper.cg()
        shine.readsFromDepthBuffer = false
        func part(_ geometry: SCNGeometry, _ material: SCNMaterial, scale: SIMD3<Float>, at position: SIMD3<Float>, order: Int = 0) -> SCNNode {
            let copy = geometry.copy() as? SCNGeometry ?? geometry
            copy.materials = [material]
            let node = SCNNode(geometry: copy)
            node.simdScale = scale
            node.simdPosition = position
            node.castsShadow = false
            node.renderingOrder = order
            return node
        }
        for side in [-1.0, 1.0] {
            let holder = SCNNode()
            let scaler = SCNNode()
            scaler.addChildNode(part(ball, dark, scale: SIMD3(0.16, 0.2, 0.095), at: .zero))
            let disc = part(SCNPlane(width: 2, height: 2), iris, scale: SIMD3(0.115, 0.125, 1), at: SIMD3(0, -0.03, 0.09), order: 3)
            disc.simdEulerAngles = SIMD3(-0.12, 0, 0)
            scaler.addChildNode(disc)
            scaler.addChildNode(part(ball, shine, scale: SIMD3(0.05, 0.055, 0.025), at: SIMD3(0.045, 0.07, 0.092), order: 4))
            scaler.addChildNode(part(ball, shine, scale: SIMD3(0.022, 0.022, 0.014), at: SIMD3(-0.05, -0.085, 0.09), order: 4))
            holder.addChildNode(scaler)
            head.addChildNode(holder)
            eyes.append((side, holder, scaler))
        }
    }

    private static func glowPlane(_ image: CGImage?, size: CGFloat, z: Float, order: Int, tint: CGColor? = nil) -> (SCNNode, SCNMaterial) {
        let material = SCNMaterial()
        material.lightingModel = .constant
        material.diffuse.contents = image
        if let tint { material.multiply.contents = tint }
        material.isDoubleSided = true
        material.writesToDepthBuffer = false
        material.transparencyMode = .aOne
        material.blendMode = .alpha
        let plane = SCNPlane(width: size, height: size)
        plane.materials = [material]
        let node = SCNNode(geometry: plane)
        node.simdPosition = SIMD3(0, 0, z)
        node.renderingOrder = order
        node.castsShadow = false
        node.isHidden = true
        return (node, material)
    }

    private static func sprite(_ material: SCNMaterial, size: CGFloat, order: Int = 5) -> SCNNode {
        material.lightingModel = .constant
        material.isDoubleSided = true
        material.readsFromDepthBuffer = false
        material.writesToDepthBuffer = false
        material.transparencyMode = .aOne
        material.blendMode = .alpha
        let plane = SCNPlane(width: size, height: size)
        plane.materials = [material]
        let node = SCNNode(geometry: plane)
        node.constraints = [SCNBillboardConstraint()]
        node.renderingOrder = order
        node.castsShadow = false
        node.isHidden = true
        return node
    }

    private func buildLight() {
        (halo, haloMaterial) = Self.glowPlane(AvatarPainter.glowDisc(side: 256), size: 5.6, z: -0.72, order: -3, tint: AvatarLook.paper.cg())
        root.addChildNode(halo)
        sunRays = Self.glowPlane(AvatarPainter.sun(side: 512), size: 7.2, z: -0.7, order: -2).0
        root.addChildNode(sunRays)
        let ringImage = AvatarPainter.ring(side: 256)
        for _ in 0 ..< AvatarMotion.rippleCount {
            let (ripple, _) = Self.glowPlane(ringImage, size: 3.4, z: -0.68, order: -1, tint: AvatarLook.ripple.cg())
            root.addChildNode(ripple)
            ripples.append(ripple)
        }
        let pollen = AvatarPainter.pollen(side: 64)
        for _ in 0 ..< AvatarMotion.moteCount {
            let material = SCNMaterial()
            material.diffuse.contents = pollen
            let node = Self.sprite(material, size: 1)
            root.addChildNode(node)
            motes.append(node)
        }
        let mote = AvatarPainter.mote(side: 64)
        for _ in AvatarMotion.sunMoteSeeds {
            let material = SCNMaterial()
            material.diffuse.contents = mote
            let node = Self.sprite(material, size: 1)
            root.addChildNode(node)
            sunMotes.append(node)
        }
    }

    private func buildSymbol() {
        let node = Self.sprite(symbolMaterial, size: Self.symbolSize, order: 6)
        node.isHidden = false
        symbol.addChildNode(node)
        symbol.simdPosition = Self.symbolSpot
        symbol.isHidden = true
        root.addChildNode(symbol)
    }

    func apply(_ pose: AvatarPose) {
        Self.committing { move(to: pose) }
    }

    private func move(to pose: AvatarPose) {
        root.simdPosition = SIMD3(0, Float(pose.rootY), 0)
        root.simdEulerAngles = SIMD3(Float(pose.rootRotation.x), Float(pose.rootRotation.y), 0)
        let kept = 1 - pose.bodyShrink
        body.simdScale = SIMD3(Float(pose.bodyScale.x * kept), Float(pose.bodyScale.y * kept), Float(kept))
        body.simdPosition = SIMD3(0, Float(pose.bodyLift), 0)
        body.simdEulerAngles = SIMD3(Float(pose.bodyRotation.x), 0, Float(pose.bodyRotation.z))
        frontRing.simdEulerAngles = SIMD3(0, 0, Float(pose.frontSpin))
        backRing.simdEulerAngles = SIMD3(0, 0, Float(pose.backSpin))
        for (petal, shape) in zip(petals, pose.petals) {
            petal.node.simdScale = SIMD3(1, Float(shape.scale), 1)
            petal.node.simdEulerAngles = SIMD3(Float(shape.tilt), petal.twist, 0)
        }
        for (petal, shape) in zip(backPetals, pose.backPetals) {
            petal.node.simdScale = SIMD3(1, Float(shape.scale), 1)
            petal.node.simdEulerAngles = SIMD3(Float(shape.tilt), petal.twist, 0)
        }
        head.simdEulerAngles = SIMD3(Float(pose.headRotation.x), Float(pose.headRotation.y), Float(pose.headRotation.z))
        head.simdPosition = SIMD3(0, 0, Float(pose.headZ))
        let tip = Self.surface(x: pose.nose.x, y: pose.nose.y)
        nose.simdPosition = SIMD3(Float(tip.x), Float(tip.y), Float(tip.z - 0.03))
        nose.simdScale = SIMD3(Float(0.135 * pose.nose.width), Float(0.1 * pose.nose.height), 0.09)
        for eye in eyes {
            place(eye.holder, x: eye.side * 0.39 + pose.look.x * 0.06, y: 0.03 + pose.look.y * 0.055)
            let size = Float(pose.eyeSize)
            eye.scaler.simdScale = SIMD3(size, size * Float(pose.eyeOpenness), size)
            eye.holder.isHidden = pose.eyeOpenness <= 0.05
        }
        showFace(pose.face.snapped(steps: Self.faceSteps))
        show(pose.light, mood: pose.mood)
        show(pose.errand, arrived: pose.bodyShrink / AvatarErrand.fullShrink)
        symbol.isHidden = !pose.mood.showsSymbol
        if pose.mood.showsSymbol {
            let frame = Int((pose.time * Self.symbolFramesPerSecond).rounded(.down))
            if shownSymbol?.mood != pose.mood || shownSymbol?.frame != frame {
                shownSymbol = (pose.mood, frame)
                symbolMaterial.diffuse.contents = AvatarPainter.symbol(for: pose.mood, time: pose.time, moodTime: pose.moodTime, side: symbolSide)
            }
            symbol.simdPosition = SIMD3(Self.symbolSpot.x, Float(pose.symbolY), Self.symbolSpot.z)
        } else {
            shownSymbol = nil
        }
    }

    private func show(_ errand: AvatarErrandPose?, arrived: Double) {
        guard errand != nil || courier?.isOut == true else { return }
        let courier = courier ?? AvatarCourier(in: root)
        self.courier = courier
        courier.apply(errand)
        rim.intensity = AvatarErrand.mix(Self.rimGlow, Self.rimGlowAtWork, arrived) * Self.lumensPerThreeUnit
    }

    private func show(_ light: AvatarLight, mood: AvatarMood) {
        halo.isHidden = light.halo <= 0.01
        halo.opacity = CGFloat(light.halo)
        halo.simdScale = SIMD3(repeating: Float(light.haloScale))
        if tintedFor != mood, let tint = AvatarLook.halo(for: mood) {
            tintedFor = mood
            haloMaterial.multiply.contents = tint.cg()
        }
        for (node, ripple) in zip(ripples, light.ripples) {
            node.isHidden = ripple.opacity <= 0.01
            node.opacity = CGFloat(ripple.opacity)
            node.simdScale = SIMD3(Float(ripple.scale), Float(ripple.scale), 1)
        }
        for (node, mote) in zip(motes, light.motes) {
            node.isHidden = mote.size <= 0.01
            node.simdPosition = SIMD3(Float(mote.x), Float(mote.y), 1.3)
            node.simdScale = SIMD3(Float(mote.size), Float(mote.size), 1)
        }
        sunRays.isHidden = light.sun <= 0.01
        sunRays.opacity = CGFloat(light.sun)
        sunRays.simdEulerAngles = SIMD3(0, 0, Float(light.sunTurn))
        sunRays.simdScale = SIMD3(repeating: Float(light.sunScale))
        for (node, mote) in zip(sunMotes, light.sunMotes) {
            node.isHidden = mote.size <= 0.005
            node.simdPosition = SIMD3(Float(mote.x), Float(mote.y), 1.3)
            node.simdScale = SIMD3(Float(mote.size), Float(mote.size), 1)
        }
    }

    private func showFace(_ features: AvatarFeatures) {
        guard features != shownFace else { return }
        shownFace = features
        faceChanges += 1
        if let image = faces[features] {
            faceMaterial.diffuse.contents = image
            return
        }
        guard let image = AvatarPainter.face(features, side: faceSide) else { return }
        facePaints += 1
        if faces.count >= Self.keptFaces { faces.removeAll(keepingCapacity: true) }
        faces[features] = image
        faceMaterial.diffuse.contents = image
    }

    private static func surface(x: Double, y: Double) -> SIMD3<Double> {
        let size = AvatarLook.headSize
        let nx = x / size.x
        let ny = y / size.y
        return SIMD3(x, y, size.z * sqrt(max(0.02, 1 - nx * nx - ny * ny)))
    }

    private func place(_ node: SCNNode, x: Double, y: Double) {
        let size = AvatarLook.headSize
        let point = Self.surface(x: x, y: y)
        let surface = SIMD3(Float(point.x), Float(point.y), Float(point.z))
        let normal = simd_normalize(SIMD3(Float(point.x / (size.x * size.x)), Float(point.y / (size.y * size.y)), Float(point.z / (size.z * size.z))))
        node.simdPosition = surface - normal * 0.004
        node.simdOrientation = simd_quatf(from: SIMD3(0, 0, 1), to: normal)
    }

    static func environment() -> CGImage? {
        let width = 256
        let height = 128
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let gradient = CGGradient(colorsSpace: space, colors: [AvatarRGB(0xFFF8EE).cg(), AvatarRGB(0xE9D2B4).cg(), AvatarRGB(0x5A3C22).cg()] as CFArray, locations: [0, 0.5, 1]),
              let window = CGGradient(colorsSpace: space, colors: [AvatarRGB(0xFFFFFF).cg(), AvatarRGB(0xFFFFFF).cg(0)] as CFArray, locations: [0, 1])
        else { return nil }
        context.drawLinearGradient(gradient, start: CGPoint(x: 0, y: height), end: CGPoint(x: 0, y: 0), options: [])
        for spot in [CGPoint(x: 64, y: 92), CGPoint(x: 176, y: 84)] {
            context.drawRadialGradient(window, startCenter: spot, startRadius: 0, endCenter: spot, endRadius: 26, options: [])
        }
        return context.makeImage()
    }
}
#endif
