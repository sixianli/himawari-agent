#if os(iOS) || os(macOS)
import CoreGraphics
import Foundation
import HimawariCore
import SceneKit
import simd

extension SCNNode {
    func turn(_ angles: SIMD3<Float>) {
        simdOrientation = simd_quatf(angle: angles.x, axis: SIMD3(1, 0, 0)) * simd_quatf(angle: angles.y, axis: SIMD3(0, 1, 0)) * simd_quatf(angle: angles.z, axis: SIMD3(0, 0, 1))
    }
}

final class AvatarScene {
    private struct Eye {
        let holder: SCNNode
        let ball: SCNNode
        let picture: SCNMaterial
        let sparks: [SCNNode]
        let upper: SCNNode
        let lower: SCNNode
        let brim: SCNNode
    }

    private struct Arm {
        let shoulder: SCNNode
        let wrist: SCNNode
    }

    let scene = SCNScene()
    let camera = SCNNode()
    private let root = SCNNode()
    private let body = SCNNode()
    private let frontRing = SCNNode()
    private let backRing = SCNNode()
    private let head = SCNNode()
    private let faceMaterial = SCNMaterial()
    private let symbolMaterial = SCNMaterial()
    private let symbol = SCNNode()
    private let stem = SCNNode()
    private var sunRays = SCNNode()
    private var sunMaterial = SCNMaterial()
    private var halo = SCNNode()
    private var haloMaterial = SCNMaterial()
    private var ripples: [(node: SCNNode, material: SCNMaterial)] = []
    private var motes: [SCNNode] = []
    private var sunMotes: [SCNNode] = []
    private var petals: [(node: SCNNode, twist: Float)] = []
    private var backPetals: [(node: SCNNode, twist: Float)] = []
    private var expressions: [SCNMorpher] = []
    private var eyes: [Eye] = []
    private var arms: [Arm] = []
    private var courier: AvatarCourier?
    private var paper: AvatarPaper?
    private var flowerIsBuilt = false
    private let ambient = SCNLight()
    private let lamps: [(lamp: KeyPath<AvatarStage, AvatarStage.Lamp>, light: SCNLight, node: SCNNode)] = AvatarStage.hung.map { ($0, SCNLight(), SCNNode()) }
    private var sunlit: [SCNMaterial] = []
    private var litFor: Double?
    private let pixels: Int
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
    static let symbolSpot = SIMD3<Float>(1.06, 1, 1.4)
    static let symbolSize: CGFloat = 0.98
    static let fieldOfView = 30.0
    static let cameraDistance: Float = 10.2
    static let cameraHeight = -0.14
    static let cameraRise = 0.4
    static let symbolSharpness = 1.5
    static let eyeSide = 512

    static func symbolSide(pixels: Int) -> Int {
        let depth = Double(cameraDistance - symbolSpot.z)
        let seen = 2 * depth * tan(fieldOfView / 2 * Double.pi / 180)
        let shown = Double(pixels) * Double(symbolSize) / seen
        return max(48, min(256, Int((shown * symbolSharpness).rounded(.up))))
    }

    init(pixels: Int, look: ShownLook = .sunflower) {
        self.pixels = pixels
        faceSide = max(128, min(256, pixels * 3 / 2))
        symbolSide = Self.symbolSide(pixels: pixels)
        shadowSide = max(256, min(512, pixels * 4))
        Self.committing {
            build()
            dress(as: look)
        }
    }

    private static func committing(_ changes: () -> Void) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = 0
        changes()
        SCNTransaction.commit()
    }

    private func build() {
        scene.background.contents = nil
        scene.lightingEnvironment.contents = AvatarPainter.room()
        buildCamera()
        buildLights()
        scene.rootNode.addChildNode(root)
        root.addChildNode(body)
        buildLight()
        buildSymbol()
    }

    private func buildFlower() {
        guard !flowerIsBuilt else { return }
        flowerIsBuilt = true
        for node in [backRing, frontRing, head] { body.addChildNode(node) }
        head.simdPosition = SIMD3(0, 0, 0.36)
        buildPetals()
        buildHead()
        buildEyes()
        buildPlant()
        if let litFor { shine(AvatarStage.at(litFor)) }
    }

    var worn: ShownLook { paper?.look ?? .sunflower }

    var paperPicture: LookPicture? { paper?.picture }

    func wear(_ look: ShownLook) {
        guard look != worn else { return }
        Self.committing { dress(as: look) }
    }

    private func dress(as look: ShownLook) {
        paper?.node.removeFromParentNode()
        paper = look.files.isEmpty ? nil : AvatarPaper(look, pixels: pixels)
        if let paper {
            scene.rootNode.addChildNode(paper.node)
        } else {
            buildFlower()
        }
        for part in [body, stem] + arms.map(\.shoulder) { part.isHidden = paper != nil }
    }

    private func buildCamera() {
        let lens = SCNCamera()
        lens.fieldOfView = Self.fieldOfView
        lens.projectionDirection = .vertical
        lens.zNear = 0.1
        lens.zFar = 50
        lens.wantsHDR = false
        camera.camera = lens
        camera.simdPosition = SIMD3(0, Float(Self.cameraHeight), Self.cameraDistance)
        scene.rootNode.addChildNode(camera)
    }

    private func buildLights() {
        ambient.type = .ambient
        let everywhere = SCNNode()
        everywhere.light = ambient
        scene.rootNode.addChildNode(everywhere)
        for (lamp, light, node) in lamps {
            light.type = .directional
            node.light = light
            scene.rootNode.addChildNode(node)
            guard lamp == AvatarStage.castsShadows else { continue }
            light.castsShadow = true
            light.shadowMode = .forward
            light.shadowRadius = 6
            light.shadowSampleCount = 8
            light.shadowMapSize = CGSize(width: shadowSide, height: shadowSide)
            light.orthographicScale = 3
            light.shadowColor = CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.3)
            light.shadowBias = 0.02
        }
    }

    private func light(_ amount: Double) {
        guard litFor != amount else { return }
        litFor = amount
        let stage = AvatarStage.at(amount)
        scene.lightingEnvironment.intensity = CGFloat(stage.surroundings * AvatarStage.brightest * AvatarStage.sceneKitDims)
        Self.shine(stage.ambient, on: ambient)
        for (lamp, light, node) in lamps {
            let wanted = stage[keyPath: lamp]
            Self.shine(wanted, on: light)
            node.simdPosition = SIMD3<Float>(wanted.spot)
            node.simdLook(at: .zero)
        }
        shine(stage)
    }

    private func shine(_ stage: AvatarStage) {
        for material in sunlit { AvatarSkin.shine(stage.through, through: material) }
    }

    private static func shine(_ lamp: AvatarStage.Lamp, on light: SCNLight) {
        light.color = CGColor(srgbRed: AvatarStage.shut(lamp.color.x), green: AvatarStage.shut(lamp.color.y), blue: AvatarStage.shut(lamp.color.z), alpha: 1)
        light.intensity = CGFloat(lamp.power * AvatarStage.lumensPerUnit)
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

    static func geometry(_ mesh: AvatarMesh, _ material: SCNMaterial) -> SCNGeometry {
        let geometry = geometry(mesh)
        geometry.materials = [material]
        return geometry
    }

    static func part(_ mesh: AvatarMesh, _ material: SCNMaterial, order: Int = 0, castsShadow: Bool = false) -> SCNNode {
        let node = SCNNode(geometry: geometry(mesh, material))
        node.castsShadow = castsShadow
        node.renderingOrder = order
        return node
    }

    private static func geometry(_ mesh: AvatarMesh) -> SCNGeometry {
        let sources = [
            source(mesh.points, semantic: .vertex, components: 3),
            source(mesh.normals, semantic: .normal, components: 3),
            source(mesh.colors, semantic: .color, components: 4),
            source(mesh.uvs, semantic: .texcoord, components: 2),
        ]
        return SCNGeometry(sources: sources, elements: [SCNGeometryElement(indices: mesh.indices, primitiveType: .triangles)])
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

    private static func hang(_ child: SCNNode, in ring: SCNNode, angle: Double, depth: Float) -> SCNNode {
        let holder = SCNNode()
        holder.turn(SIMD3(0, 0, Float(angle)))
        holder.simdPosition = SIMD3(0, 0, depth)
        let pivot = SCNNode()
        pivot.simdPosition = SIMD3(0, Float(AvatarFlower.reach), 0)
        pivot.addChildNode(child)
        holder.addChildNode(pivot)
        ring.addChildNode(holder)
        return pivot
    }

    private func buildPetals() {
        let skin = AvatarSkin.sunlit(roughness: 0.34, coat: AvatarPainter.gloss(0.5) as Any, coatRoughness: 0.3)
        skin.isDoubleSided = true
        let dull = AvatarSkin.sunlit(roughness: 0.34, coat: 0, coatRoughness: 0.3)
        dull.isDoubleSided = true
        sunlit += [skin, dull]
        let backs = (0 ..< 2).map { Self.geometry(AvatarFlower.backPetal($0), dull) }
        for index in AvatarFlower.rays.indices {
            let angle = AvatarMotion.petalAngle(index)
            let petal = Self.part(AvatarFlower.petal(index), skin, castsShadow: true)
            petals.append((Self.hang(petal, in: frontRing, angle: angle, depth: 0), Float(AvatarMotion.petalTwist(index))))
            let back = SCNNode(geometry: backs[index % 2])
            back.castsShadow = false
            backPetals.append((Self.hang(back, in: backRing, angle: angle + .pi / Double(AvatarMotion.petalCount), depth: -0.14), Float(AvatarMotion.backTwist(index))))
        }
        let green = Self.glaze(roughness: 0.55, coat: 0.3, coatRoughness: 0)
        green.isDoubleSided = true
        backRing.addChildNode(Self.part(AvatarFlower.bracts(), green))
        body.addChildNode(Self.part(AvatarFlower.calyx(), Self.glaze(roughness: 0.5, coat: 0.3, coatRoughness: 0)))
    }

    private func changing(_ grow: Double = 1, front: Bool = false, material: SCNMaterial) -> SCNNode {
        let node = Self.part(AvatarFlower.skin(grow: grow, front: front), material, castsShadow: !front)
        let morpher = SCNMorpher()
        morpher.targets = [Self.geometry(AvatarFlower.skin(joy: 1, grow: grow, front: front)), Self.geometry(AvatarFlower.skin(purse: 1, grow: grow, front: front))]
        morpher.calculationMode = .normalized
        node.morpher = morpher
        expressions.append(morpher)
        return node
    }

    private func buildHead() {
        let skin = AvatarSkin.sunlit(roughness: 0.46, coat: 0.3, coatRoughness: 0.4)
        skin.emission.contents = AvatarLook.skinGlow.cg()
        skin.emission.intensity = 0.06
        sunlit.append(skin)
        let mesh = changing(material: skin)
        head.addChildNode(mesh)
        faceMaterial.lightingModel = .physicallyBased
        faceMaterial.metalness.contents = 0
        faceMaterial.roughness.contents = 1
        faceMaterial.transparencyMode = .aOne
        faceMaterial.blendMode = .alpha
        faceMaterial.writesToDepthBuffer = false
        faceMaterial.diffuse.wrapS = .clamp
        faceMaterial.diffuse.wrapT = .clamp
        faceMaterial.diffuse.mipFilter = .linear
        let decal = changing(1.004, front: true, material: faceMaterial)
        decal.geometry?.firstMaterial = faceMaterial
        decal.renderingOrder = 2
        mesh.addChildNode(decal)
    }

    private func buildEyes() {
        let image = AvatarPainter.eye(side: Self.eyeSide)
        let shine = SCNMaterial()
        shine.lightingModel = .constant
        shine.diffuse.contents = AvatarLook.paper.cg()
        let skin = Self.glaze(roughness: 0.46, coat: 0.3, coatRoughness: 0.4)
        skin.emission.contents = AvatarLook.skinGlow.cg()
        skin.emission.intensity = 0.06
        skin.isDoubleSided = true
        for side in [-1.0, 1.0] {
            let picture = Self.glaze(roughness: 0.5, coat: 0.5, coatRoughness: 0.12)
            picture.diffuse.contents = image
            picture.diffuse.wrapS = .clamp
            picture.diffuse.wrapT = .clamp
            picture.diffuse.mipFilter = .linear
            let holder = SCNNode()
            holder.simdPosition = SIMD3(Float(side * AvatarEye.spot.x), Float(AvatarEye.spot.y), Float(AvatarEye.depth()))
            holder.turn(SIMD3(-0.12, Float(side * 0.4), Float(-side * 0.05)))
            let ball = SCNNode()
            ball.addChildNode(Self.part(AvatarEye.ball(), picture))
            let sparks = AvatarEye.sparks.map { spark in
                let node = Self.part(AvatarMesh.ball(1, 0xFFFFFF, around: 14, down: 10), shine)
                node.simdScale = SIMD3(Float(spark.size * 1.12), Float(spark.size), 0.03)
                return node
            }
            let upper = Self.part(AvatarMesh.joined([AvatarEye.shell(1.035), AvatarEye.brim(1.035, 0.045)]), skin)
            let lower = Self.part(AvatarEye.shell(1.025).placed(0, 0, 0, turned: SIMD3(.pi, 0, 0)), skin)
            let brim = Self.part(AvatarEye.brim(1.025, 0.022), skin)
            lower.addChildNode(brim)
            for node in sparks + [upper, lower] { ball.addChildNode(node) }
            holder.addChildNode(ball)
            head.addChildNode(holder)
            eyes.append(Eye(holder: holder, ball: ball, picture: picture, sparks: sparks, upper: upper, lower: lower, brim: brim))
        }
    }

    private func buildPlant() {
        let green = Self.glaze(roughness: 0.42, coat: 0.35, coatRoughness: 0.35)
        green.isDoubleSided = true
        stem.simdPosition = AvatarPlant.foot
        stem.addChildNode(Self.part(AvatarPlant.stem(), green))
        root.addChildNode(stem)
        let leaf = Self.geometry(AvatarFlower.leaf(), green)
        for side: Float in [-1, 1] {
            let shoulder = SCNNode()
            shoulder.addChildNode(Self.part(AvatarPlant.arm(side: side), green))
            let wrist = SCNNode(geometry: leaf)
            wrist.castsShadow = true
            wrist.simdPosition = SIMD3(0, Float(AvatarArm.length - 0.05), 0)
            shoulder.addChildNode(wrist)
            root.addChildNode(shoulder)
            arms.append(Arm(shoulder: shoulder, wrist: wrist))
        }
    }

    static func glowPlane(_ image: CGImage?, size: CGFloat, z: Float, order: Int, tint: CGColor? = nil) -> (SCNNode, SCNMaterial) {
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

    private static func backlight(_ image: CGImage?, size: CGFloat, z: Float, order: Int, tint: CGColor? = nil) -> (node: SCNNode, material: SCNMaterial) {
        let (node, material) = glowPlane(image, size: size, z: z, order: order, tint: tint)
        AvatarSkin.backlight(material)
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
        (halo, haloMaterial) = Self.backlight(AvatarPainter.glowDisc(side: 256), size: 5.6, z: -0.95, order: -3, tint: AvatarLook.paper.cg())
        root.addChildNode(halo)
        (sunRays, sunMaterial) = Self.backlight(AvatarPainter.sun(side: 512), size: 7.2, z: -1, order: -2)
        root.addChildNode(sunRays)
        let ringImage = AvatarPainter.ring(side: 256)
        for _ in 0 ..< AvatarMotion.rippleCount {
            let ripple = Self.backlight(ringImage, size: 3.4, z: -0.92, order: -1, tint: AvatarLook.ripple.cg())
            root.addChildNode(ripple.node)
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

    func apply(_ pose: AvatarPose, settled: Bool = false) {
        Self.committing { move(to: pose, settled: settled) }
    }

    private func move(to pose: AvatarPose, settled: Bool) {
        light(pose.stage)
        let height = Self.cameraHeight + Self.cameraRise * pose.rise
        camera.simdPosition = SIMD3(0, Float(height), Self.cameraDistance)
        root.simdPosition = SIMD3(0, Float(pose.rootY), 0)
        root.turn(SIMD3(Float(pose.rootRotation.x), Float(pose.rootRotation.y), 0))
        if let paper {
            paper.show(pose, cameraHeight: height, settled: settled)
        } else {
            moveFlower(to: pose)
        }
        show(pose.light, mood: pose.mood)
        show(pose.errand)
        showSymbol(pose)
    }

    private func moveFlower(to pose: AvatarPose) {
        let kept = 1 - pose.bodyShrink
        body.simdScale = SIMD3(Float(pose.bodyScale.x * kept), Float(pose.bodyScale.y * kept), Float(kept))
        body.simdPosition = SIMD3(Float(pose.bodyPosition.x), Float(pose.bodyPosition.y), 0)
        body.turn(SIMD3(Float(pose.bodyRotation.x), Float(pose.bodyRotation.y), Float(pose.bodyRotation.z)))
        frontRing.turn(SIMD3(0, 0, Float(pose.frontSpin)))
        backRing.turn(SIMD3(0, 0, Float(pose.backSpin)))
        for (nodes, shapes) in [(petals, pose.petals), (backPetals, pose.backPetals)] {
            for (petal, shape) in zip(nodes, shapes) {
                petal.node.simdScale = SIMD3(1, Float(shape.scale), 1)
                petal.node.turn(SIMD3(Float(shape.tilt), petal.twist, Float(shape.swing)))
            }
        }
        head.turn(SIMD3(Float(pose.headRotation.x), Float(pose.headRotation.y), Float(pose.headRotation.z)))
        head.simdPosition = SIMD3(0, 0, Float(pose.headZ))
        for morpher in expressions {
            morpher.setWeight(CGFloat(pose.cheer), forTargetAt: 0)
            morpher.setWeight(CGFloat(pose.purse), forTargetAt: 1)
        }
        for (eye, shape) in zip(eyes, pose.eyes) { show(shape, on: eye, size: pose.eyeSize) }
        let tall = AvatarPlant.height + pose.stem.y
        stem.turn(SIMD3(0, 0, Float(-atan2(pose.stem.x, tall))))
        stem.simdScale = SIMD3(1, Float(hypot(pose.stem.x, tall) / AvatarPlant.height), 1)
        for (arm, shape) in zip(arms, pose.arms) { show(shape, on: arm) }
        showFace(pose.face.snapped(steps: Self.faceSteps))
    }

    private func showSymbol(_ pose: AvatarPose) {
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

    private func show(_ shape: AvatarEyePose, on eye: Eye, size: Double) {
        eye.holder.isHidden = shape.isHidden
        guard !shape.isHidden else { return }
        eye.holder.simdScale = SIMD3(repeating: Float(size))
        let squeeze = shape.squeeze
        eye.ball.simdScale = SIMD3(Float(AvatarEye.size.x), Float(AvatarEye.size.y), Float(AvatarEye.size.z * (1 - 0.5 * squeeze)))
        eye.picture.diffuse.contentsTransform = SCNMatrix4MakeTranslation(SCNFloat(-shape.gaze.x / 2), SCNFloat(shape.gaze.y / 2), 0)
        for (node, spark) in zip(eye.sparks, AvatarEye.sparks) {
            let x = spark.x + shape.gaze.x * 0.75
            let y = spark.y + shape.gaze.y * 0.75
            node.isHidden = squeeze >= 0.35
            node.simdPosition = SIMD3(Float(x), Float(y), Float(max(0.05, 1 - x * x - y * y).squareRoot() + 0.004))
            node.turn(SIMD3(Float(-y * 0.9), Float(x * 0.9), 0))
        }
        eye.upper.turn(SIMD3(Float(-shape.upper), 0, Float(shape.slant)))
        eye.lower.turn(SIMD3(Float(-shape.lower), 0, 0))
        eye.brim.isHidden = shape.lower <= -0.7
    }

    private func show(_ shape: AvatarArmPose, on arm: Arm) {
        arm.shoulder.simdPosition = SIMD3<Float>(shape.shoulder)
        arm.shoulder.simdOrientation = simd_quatf(angle: Float(shape.out), axis: SIMD3(0, 0, 1)) * simd_quatf(angle: Float(shape.forward), axis: SIMD3(1, 0, 0))
        arm.shoulder.simdScale = SIMD3(repeating: Float(shape.length))
        arm.wrist.turn(SIMD3<Float>(shape.wrist))
        arm.wrist.simdScale = SIMD3(repeating: Float(shape.leaf))
    }

    private func show(_ errand: AvatarErrandPose?) {
        guard errand != nil || courier?.isOut == true else { return }
        let courier = courier ?? AvatarCourier(in: root)
        self.courier = courier
        courier.apply(errand)
    }

    var carried: AvatarThing? { courier?.carried }

    private func show(_ light: AvatarLight, mood: AvatarMood) {
        halo.isHidden = light.halo <= 0.01
        AvatarSkin.glow(light.halo, from: haloMaterial)
        halo.simdScale = SIMD3(repeating: Float(light.haloScale))
        if tintedFor != mood, let tint = AvatarLook.halo(for: mood) {
            tintedFor = mood
            haloMaterial.multiply.contents = tint.cg()
        }
        for ((node, material), ripple) in zip(ripples, light.ripples) {
            node.isHidden = ripple.opacity <= 0.01
            AvatarSkin.glow(ripple.opacity, from: material)
            node.simdScale = SIMD3(Float(ripple.scale), Float(ripple.scale), 1)
        }
        for (node, mote) in zip(motes, light.motes) {
            node.isHidden = mote.size <= 0.01
            node.simdPosition = SIMD3(Float(mote.x), Float(mote.y), 1.3)
            node.simdScale = SIMD3(Float(mote.size), Float(mote.size), 1)
        }
        sunRays.isHidden = light.sun <= 0.01
        AvatarSkin.glow(light.sun, from: sunMaterial)
        sunRays.turn(SIMD3(0, 0, Float(light.sunTurn)))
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
}
#endif
