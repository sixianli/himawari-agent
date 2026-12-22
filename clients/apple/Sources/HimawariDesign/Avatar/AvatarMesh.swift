import Foundation

struct AvatarMesh: Sendable {
    typealias Point = SIMD3<Float>

    private(set) var points: [Point] = []
    private(set) var normals: [Point] = []
    private(set) var colors: [SIMD4<Float>] = []
    private(set) var uvs: [SIMD2<Float>] = []
    private(set) var indices: [UInt16] = []

    var triangles: Int { indices.count / 3 }

    static func linear(_ color: AvatarRGB) -> SIMD4<Float> {
        func open(_ v: Double) -> Float { Float(v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)) }
        return SIMD4(open(color.red), open(color.green), open(color.blue), 1)
    }

    static func unit(_ v: Point) -> Point {
        let length = (v * v).sum().squareRoot()
        return length > 0 ? v / length : Point(0, 0, 1)
    }

    private mutating func add(_ point: Point, normal: Point, color: SIMD4<Float>, uv: SIMD2<Float> = .zero) {
        points.append(point)
        normals.append(normal)
        colors.append(color)
        uvs.append(uv)
    }

    mutating func merge(_ other: AvatarMesh, at offset: Point = .zero, turned angle: Float = 0) {
        let base = UInt16(points.count)
        func turn(_ p: Point) -> Point { Point(p.x * cos(angle) + p.z * sin(angle), p.y, p.z * cos(angle) - p.x * sin(angle)) }
        points += other.points.map { turn($0) + offset }
        normals += other.normals.map(turn)
        colors += other.colors
        uvs += other.uvs
        indices += other.indices.map { $0 + base }
    }

    enum Axis { case up, along }

    struct Band {
        let from: Double
        let to: Double
        let rings: Int
        let color: AvatarRGB
    }

    mutating func ball(_ size: Point, at center: Point = .zero, axis: Axis = .up, around: Int, bands: [Band]) {
        for band in bands {
            let color = Self.linear(band.color)
            let base = points.count
            for ring in 0 ... band.rings {
                let theta = (band.from + (band.to - band.from) * Double(ring) / Double(band.rings)) * Double.pi
                for step in 0 ... around {
                    let direction = Self.direction(theta: theta, phi: Double(step) / Double(around) * 2 * Double.pi, axis: axis)
                    add(center + direction * size, normal: Self.unit(direction / size), color: color)
                }
            }
            grid(from: base, columns: around, rows: band.rings)
        }
    }

    mutating func ball(_ size: Point, at center: Point = .zero, axis: Axis = .up, around: Int, down: Int, color: AvatarRGB) {
        ball(size, at: center, axis: axis, around: around, bands: [Band(from: 0, to: 1, rings: down, color: color)])
    }

    mutating func painted(_ radius: Float, around: Int, down: Int, color: (_ across: Double, _ below: Double) -> AvatarRGB) {
        let base = points.count
        for ring in 0 ... down {
            for step in 0 ... around {
                let across = Double(step) / Double(around)
                let below = Double(ring) / Double(down)
                let direction = Self.direction(theta: below * Double.pi, phi: across * 2 * Double.pi, axis: .up)
                add(direction * radius, normal: direction, color: Self.linear(color(across, below)))
            }
        }
        grid(from: base, columns: around, rows: down)
    }

    struct Fur {
        let layers: Int
        let length: Float
        let sag: Float
        let combs: Float
    }

    mutating func fur(_ size: Point, at center: Point = .zero, axis: Axis = .up, around: Int, down: Int, _ fur: Fur, color: (_ below: Double) -> AvatarRGB) {
        for layer in 0 ..< fur.layers {
            let height = Float(layer + 1) / Float(fur.layers)
            let light = 0.62 + 0.6 * height
            let base = points.count
            for ring in 0 ... down {
                let below = Double(ring) / Double(down)
                let tint = Self.linear(color(below)) * SIMD4(light, light, light, 1)
                for step in 0 ... around {
                    let across = Double(step) / Double(around)
                    let direction = Self.direction(theta: below * Double.pi, phi: across * 2 * Double.pi, axis: axis)
                    let normal = Self.unit(direction / size)
                    let droop = Point(0, -fur.sag * height * height, 0)
                    let row = (Float(layer) + 0.02 + 0.96 * Float(below)) / Float(fur.layers)
                    add(center + direction * size + normal * fur.length * height + droop, normal: normal, color: tint, uv: SIMD2(Float(across) * fur.combs, row))
                }
            }
            grid(from: base, columns: around, rows: down)
        }
    }

    private static func direction(theta: Double, phi: Double, axis: Axis) -> Point {
        let pole = Float(cos(theta))
        let a = Float(-cos(phi) * sin(theta))
        let b = Float(sin(phi) * sin(theta))
        return axis == .up ? Point(a, pole, b) : Point(-pole, a, b)
    }

    private mutating func grid(from base: Int, columns: Int, rows: Int) {
        for j in 0 ..< rows {
            for i in 0 ..< columns {
                let a = UInt16(base + j * (columns + 1) + i)
                let c = a + UInt16(columns + 1)
                indices += [a, c, a + 1, a + 1, c, c + 1]
            }
        }
    }

    mutating func tube(_ line: [Point], radius: Float, around: Int, color: AvatarRGB) {
        let base = points.count
        let tint = Self.linear(color)
        for (index, center) in line.enumerated() {
            let ahead = Self.unit(line[min(line.count - 1, index + 1)] - line[max(0, index - 1)])
            let side = Point(ahead.y, -ahead.x, 0)
            for step in 0 ... around {
                let phi = Float(step) / Float(around) * 2 * Float.pi
                let normal = side * cos(phi) + Point(0, 0, 1) * sin(phi)
                add(center + normal * radius, normal: normal, color: tint)
            }
        }
        grid(from: base, columns: around, rows: line.count - 1)
    }

    static func arc(radius: Float, at center: Point, from: Float, to: Float, pieces: Int) -> [Point] {
        (0 ... pieces).map { piece in
            let angle = from + (to - from) * Float(piece) / Float(pieces)
            return center + Point(cos(angle) * radius, sin(angle) * radius, 0)
        }
    }

    mutating func plate(_ outline: [SIMD2<Float>], from hub: SIMD2<Float>, depth: Float, at offset: Point = .zero, color: AvatarRGB, bevel: Float = 0.012) {
        let tint = Self.linear(color)
        let count = outline.count
        let outward: [SIMD2<Float>] = outline.indices.map { index in
            let edge = outline[(index + 1) % count] - outline[(index + count - 1) % count]
            let length = (edge * edge).sum().squareRoot()
            return length > 0 ? SIMD2(edge.y, -edge.x) / length : .zero
        }
        let rings: [(grow: Float, z: Float, lean: Float)] = [(0, 0, 0), (bevel, bevel, 0), (bevel, depth, 0.4), (0, depth + bevel, 1)]
        let base = points.count
        for ring in rings {
            for index in 0 ... count {
                let at = index % count
                let edge = outline[at] + outward[at] * ring.grow
                let normal = Self.unit(Point(outward[at].x * (1 - ring.lean), outward[at].y * (1 - ring.lean), ring.lean))
                add(Point(edge.x, edge.y, ring.z) + offset, normal: normal, color: tint)
            }
        }
        for ring in 0 ..< rings.count - 1 {
            for index in 0 ..< count {
                let a = UInt16(base + ring * (count + 1) + index)
                let c = a + UInt16(count + 1)
                indices += [a, a + 1, c, a + 1, c + 1, c]
            }
        }
        for (z, facing) in [(depth + bevel, Float(1)), (Float(0), Float(-1))] {
            let middle = UInt16(points.count)
            let normal = Point(0, 0, facing)
            add(Point(hub.x, hub.y, z) + offset, normal: normal, color: tint)
            for corner in outline { add(Point(corner.x, corner.y, z) + offset, normal: normal, color: tint) }
            for index in 0 ..< count {
                let a = middle + 1 + UInt16(index)
                let b = middle + 1 + UInt16((index + 1) % count)
                indices += facing > 0 ? [middle, a, b] : [middle, b, a]
            }
        }
    }

    static func card(width: Float, height: Float, corner: Float, pieces: Int = 4) -> [SIMD2<Float>] {
        let w = width / 2 - corner
        let h = height / 2 - corner
        return [(w, -h, -0.5), (w, h, 0), (-w, h, 0.5), (-w, -h, 1)].flatMap { x, y, start in
            (0 ... pieces).map { piece in
                let angle = (Float(start) + 0.5 * Float(piece) / Float(pieces)) * Float.pi
                return SIMD2(x + cos(angle) * corner, y + sin(angle) * corner)
            }
        }
    }

    static func curve(_ a: SIMD2<Float>, _ b: SIMD2<Float>, _ c: SIMD2<Float>, _ d: SIMD2<Float>, pieces: Int) -> [SIMD2<Float>] {
        (0 ..< pieces).map { piece in
            let t = Float(piece) / Float(pieces)
            let s = 1 - t
            return a * (s * s * s) + b * (3 * s * s * t) + c * (3 * s * t * t) + d * (t * t * t)
        }
    }

    mutating func sheet(_ outline: [SIMD2<Float>], from hub: SIMD2<Float>, z: Float = 0, color: (SIMD2<Float>) -> AvatarRGB) {
        let middle = UInt16(points.count)
        for corner in [hub] + outline {
            add(Point(corner.x, corner.y, z), normal: Point(0, 0, 1), color: Self.linear(color(corner)))
        }
        for index in outline.indices {
            indices += [middle, middle + 1 + UInt16(index), middle + 1 + UInt16((index + 1) % outline.count)]
        }
    }
}
