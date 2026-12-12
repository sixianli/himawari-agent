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
    private let faceMaterial = SCNMaterial()
    private let symbolMaterial = SCNMaterial()
    private let symbol = SCNNode()
    private var petals: [SCNNode] = []
    private var backPetals: [SCNNode] = []
    private var eyes: [(side: Double, holder: SCNNode, scaler: SCNNode)] = []
    private var stars: [(node: SCNNode, material: SCNMaterial, delay: Double)] = []
    private let faceSide: Int
    private let symbolSide: Int
    private let shadowSide: Int
    private var faces: [AvatarFeatures: CGImage] = [:]
    private var shownFace: AvatarFeatures?
    private var shownSymbol: (mood: AvatarMood, frame: Int)?
    private(set) var facePaints = 0
    private(set) var faceChanges = 0
    static let faceSteps = 24.0
    static let symbolFramesPerSecond = 15.0
    static let keptFaces = 96

    init(pixels: Int) {
        faceSide = max(128, min(256, pixels * 3 / 2))
        symbolSide = max(64, min(256, pixels))
        shadowSide = max(256, min(512, pixels * 4))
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
        buildHead()
        buildEyes()
        buildSymbols()
    }

    private func buildCamera() {
        let lens = SCNCamera()
        lens.fieldOfView = 30
        lens.projectionDirection = .vertical
        lens.zNear = 0.1
        lens.zFar = 50
        lens.wantsHDR = true
        lens.wantsExposureAdaptation = false
        lens.bloomIntensity = 0
        camera.camera = lens
        camera.position = SCNVector3(0, 0, 9.3)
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
        let rim = SCNLight()
        rim.type = .directional
        rim.color = AvatarRGB(0xFFD9A0).cg()
        rim.intensity = 1.6 * Self.lumensPerThreeUnit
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

    private static func glaze(roughness: Double, coat: Double, coatRoughness: Double) -> SCNMaterial {
        let material = SCNMaterial()
        material.lightingModel = .physicallyBased
        material.metalness.contents = 0
        material.roughness.contents = roughness
        material.clearCoat.contents = coat
        material.clearCoatRoughness.contents = coatRoughness
        return material
    }

    private func buildPetals() {
        let front = Self.petal(length: 1.3, width: 0.38, cup: 0.1, puff: 0.08, curl: 0.05, shade: 1)
        let back = Self.petal(length: 1.42, width: 0.35, cup: 0.08, puff: 0.06, curl: -0.05, shade: 0.78)
        for index in 0 ..< AvatarMotion.petalCount {
            let angle = Float(index) / Float(AvatarMotion.petalCount) * .pi * 2
            let holder = SCNNode()
            holder.simdEulerAngles = SIMD3(0, 0, angle)
            let pivot = SCNNode()
            pivot.simdPosition = SIMD3(0, 0.86, 0)
            let mesh = SCNNode(geometry: front)
            mesh.castsShadow = true
            pivot.addChildNode(mesh)
            holder.addChildNode(pivot)
            frontRing.addChildNode(holder)
            petals.append(pivot)
            let backHolder = SCNNode()
            backHolder.simdEulerAngles = SIMD3(0, 0, angle + .pi / Float(AvatarMotion.petalCount))
            backHolder.simdPosition = SIMD3(0, 0, -0.16)
            let backPivot = SCNNode()
            backPivot.simdPosition = SIMD3(0, 0.8, 0)
            let backMesh = SCNNode(geometry: back)
            backMesh.castsShadow = false
            backPivot.addChildNode(backMesh)
            backHolder.addChildNode(backPivot)
            backRing.addChildNode(backHolder)
            backPetals.append(backPivot)
        }
    }

    static func petal(length: Double, width: Double, cup: Double, puff: Double, curl: Double, shade: Double) -> SCNGeometry {
        let columns = 14
        let rows = 26
        var points: [SIMD3<Float>] = []
        var colors: [SIMD4<Float>] = []
        for j in 0 ... rows {
            let t = Double(j) / Double(rows)
            let half = width * pow(sin(Double.pi * min(t * 0.92 + 0.04, 1)), 0.78) * (1 - 0.18 * t)
            for i in 0 ... columns {
                let u = Double(i) / Double(columns) * 2 - 1
                let bulge = puff * (1 - u * u) * sin(Double.pi * t)
                let groove = 0.035 * exp(-u * u * 40) * sin(Double.pi * min(t * 1.2, 1))
                let z = cup * u * u * (0.35 + t) + bulge - groove + curl * t * t
                points.append(SIMD3(Float(u * half), Float(t * length), Float(z)))
                let color = AvatarLook.petalColor(along: t, across: u, shade: shade)
                colors.append(SIMD4(Float(color.red), Float(color.green), Float(color.blue), 1))
            }
        }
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
        let geometry = mesh(points: points, colors: colors, indices: indices)
        let material = glaze(roughness: 0.42, coat: 0.75, coatRoughness: 0.22)
        material.diffuse.contents = AvatarRGB(0xFFFFFF).cg()
        material.isDoubleSided = true
        geometry.materials = [material]
        return geometry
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

    private static func mesh(points: [SIMD3<Float>], colors: [SIMD4<Float>]? = nil, uvs: [SIMD2<Float>]? = nil, indices: [UInt16]) -> SCNGeometry {
        let normals = normals(points: points, indices: indices)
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

    private func buildHead() {
        let size = AvatarLook.headSize
        let sphere = SCNSphere(radius: 1)
        sphere.segmentCount = 72
        let skin = Self.glaze(roughness: 0.5, coat: 1, coatRoughness: 0.12)
        skin.diffuse.contents = AvatarLook.dome.cg()
        sphere.materials = [skin]
        headMesh.geometry = sphere
        headMesh.simdScale = SIMD3(Float(size.x), Float(size.y), Float(size.z))
        headMesh.castsShadow = true
        head.addChildNode(headMesh)
        let decal = SCNNode(geometry: Self.frontHalf(radius: 1.004))
        faceMaterial.lightingModel = .physicallyBased
        faceMaterial.metalness.contents = 0
        faceMaterial.roughness.contents = 0.5
        faceMaterial.clearCoat.contents = 1
        faceMaterial.clearCoatRoughness.contents = 0.12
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

    static func frontHalf(radius: Double) -> SCNGeometry {
        let around = 72
        let down = 54
        var points: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        for j in 0 ... down {
            let theta = Double(j) / Double(down) * Double.pi
            for i in 0 ... around {
                let phi = Double(i) / Double(around) * Double.pi
                let x = -radius * cos(phi) * sin(theta)
                let y = radius * cos(theta)
                let z = radius * sin(phi) * sin(theta)
                points.append(SIMD3(Float(x), Float(y), Float(z)))
                uvs.append(SIMD2(Float((x / radius + 1) / 2), Float(1 - (y / radius + 1) / 2)))
            }
        }
        var indices: [UInt16] = []
        for j in 0 ..< down {
            for i in 0 ..< around {
                let a = UInt16(j * (around + 1) + i)
                let b = a + 1
                let c = a + UInt16(around + 1)
                let d = c + 1
                indices += [a, c, b, b, c, d]
            }
        }
        return mesh(points: points, uvs: uvs, indices: indices)
    }

    private func buildEyes() {
        let ball = SCNSphere(radius: 1)
        ball.segmentCount = 40
        let dark = Self.glaze(roughness: 0.18, coat: 1, coatRoughness: 0.05)
        dark.diffuse.contents = AvatarLook.eye.cg()
        let iris = Self.glaze(roughness: 0.3, coat: 1, coatRoughness: 0.05)
        iris.diffuse.contents = AvatarLook.iris.cg()
        iris.transparency = 0.9
        let shine = SCNMaterial()
        shine.lightingModel = .constant
        shine.diffuse.contents = AvatarLook.paper.cg()
        func part(_ material: SCNMaterial, scale: SIMD3<Float>, at position: SIMD3<Float>) -> SCNNode {
            let geometry = ball.copy() as? SCNGeometry ?? ball
            geometry.materials = [material]
            let node = SCNNode(geometry: geometry)
            node.simdScale = scale
            node.simdPosition = position
            node.castsShadow = false
            return node
        }
        for side in [-1.0, 1.0] {
            let holder = SCNNode()
            let scaler = SCNNode()
            scaler.addChildNode(part(dark, scale: SIMD3(0.15, 0.2, 0.085), at: .zero))
            scaler.addChildNode(part(iris, scale: SIMD3(0.1, 0.1, 0.04), at: SIMD3(0, -0.08, 0.06)))
            scaler.addChildNode(part(shine, scale: SIMD3(0.055, 0.06, 0.03), at: SIMD3(0.045, 0.07, 0.075)))
            scaler.addChildNode(part(shine, scale: SIMD3(0.024, 0.024, 0.016), at: SIMD3(-0.05, -0.09, 0.07)))
            holder.addChildNode(scaler)
            head.addChildNode(holder)
            eyes.append((side, holder, scaler))
        }
    }

    private static func sprite(_ material: SCNMaterial, size: CGFloat) -> SCNNode {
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
        node.renderingOrder = 5
        node.castsShadow = false
        return node
    }

    private func buildSymbols() {
        let symbolNode = Self.sprite(symbolMaterial, size: 1.25)
        symbolNode.simdPosition = SIMD3(1.28, 1.28, 1.4)
        symbol.addChildNode(symbolNode)
        root.addChildNode(symbol)
        let starImage = AvatarPainter.star(side: max(64, symbolSide / 2))
        let places: [SIMD2<Float>] = [SIMD2(1.55, 1.25), SIMD2(-1.7, 0.95), SIMD2(1.65, -1.2), SIMD2(-1.35, -1.5)]
        for (index, place) in places.enumerated() {
            let material = SCNMaterial()
            material.diffuse.contents = starImage
            let node = Self.sprite(material, size: 1)
            node.simdPosition = SIMD3(place.x, place.y, 1.3)
            node.isHidden = true
            root.addChildNode(node)
            stars.append((node, material, AvatarMotion.starSizes[index].delay))
        }
    }

    func apply(_ pose: AvatarPose) {
        root.simdPosition = SIMD3(0, Float(pose.rootY), 0)
        root.simdEulerAngles = SIMD3(Float(pose.rootRotation.x), Float(pose.rootRotation.y), 0)
        body.simdScale = SIMD3(Float(pose.bodyScale.x), Float(pose.bodyScale.y), 1)
        body.simdEulerAngles = SIMD3(Float(pose.bodyRotation.x), 0, Float(pose.bodyRotation.z))
        frontRing.simdEulerAngles = SIMD3(0, 0, Float(pose.frontSpin))
        backRing.simdEulerAngles = SIMD3(0, 0, Float(pose.backSpin))
        for (node, petal) in zip(petals, pose.petals) {
            node.simdScale = SIMD3(1, Float(petal.scale), 1)
            node.simdEulerAngles = SIMD3(Float(petal.tilt), 0, 0)
        }
        for (node, petal) in zip(backPetals, pose.backPetals) {
            node.simdScale = SIMD3(1, Float(petal.scale), 1)
            node.simdEulerAngles = SIMD3(Float(petal.tilt), 0, 0)
        }
        head.simdEulerAngles = SIMD3(Float(pose.headRotation.x), Float(pose.headRotation.y), Float(pose.headRotation.z))
        head.simdPosition = SIMD3(0, 0, Float(pose.headZ))
        for eye in eyes {
            place(eye.holder, x: eye.side * 0.37 + pose.look.x * 0.065, y: 0.06 + pose.look.y * 0.06)
            let size = Float(pose.eyeSize)
            eye.scaler.simdScale = SIMD3(size, size * Float(pose.eyeOpenness), size)
            eye.holder.isHidden = pose.eyeOpenness <= 0.05
        }
        showFace(pose.face.snapped(steps: Self.faceSteps))
        symbol.isHidden = !pose.mood.showsSymbol
        if pose.mood.showsSymbol {
            let frame = Int((pose.time * Self.symbolFramesPerSecond).rounded(.down))
            if shownSymbol?.mood != pose.mood || shownSymbol?.frame != frame {
                shownSymbol = (pose.mood, frame)
                symbolMaterial.diffuse.contents = AvatarPainter.symbol(for: pose.mood, time: pose.time, moodTime: pose.moodTime, side: symbolSide)
            }
            symbol.simdPosition = SIMD3(0, Float(pose.symbolY - 1.28), 0)
        } else {
            shownSymbol = nil
        }
        for (star, size) in zip(stars, pose.stars) {
            star.node.isHidden = size <= 0.01
            star.node.simdScale = SIMD3(Float(size), Float(size), 1)
            let turn = Float(pose.time * 0.8 + star.delay)
            star.material.diffuse.contentsTransform = Self.turn(turn)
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

    private static func turn(_ angle: Float) -> SCNMatrix4 {
        let center = simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0.5, 0.5, 0, 1)))
        let back = simd_float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, 1, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(-0.5, -0.5, 0, 1)))
        let rotation = simd_float4x4(simd_quatf(angle: angle, axis: SIMD3(0, 0, 1)))
        return SCNMatrix4(center * rotation * back)
    }

    private func place(_ node: SCNNode, x: Double, y: Double) {
        let size = AvatarLook.headSize
        let nx = x / size.x
        let ny = y / size.y
        let z = size.z * sqrt(max(0.02, 1 - nx * nx - ny * ny))
        let surface = SIMD3(Float(x), Float(y), Float(z))
        let normal = simd_normalize(SIMD3(Float(x / (size.x * size.x)), Float(y / (size.y * size.y)), Float(z / (size.z * size.z))))
        node.simdPosition = surface - normal * 0.035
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
