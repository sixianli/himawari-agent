import Foundation

extension AvatarMesh {
    typealias Outline = [SIMD2<Float>]

    static func slab(_ outline: Outline, from hub: SIMD2<Float>? = nil, depth: Float, _ color: UInt32, bevel: Float = 0.014) -> AvatarMesh {
        let next = Array(outline.dropFirst()) + outline.prefix(1)
        let area = zip(outline, next).reduce(Float(0)) { $0 + $1.0.x * $1.1.y - $1.1.x * $1.0.y }
        let middle = outline.reduce(SIMD2<Float>.zero, +) / Float(outline.count)
        var mesh = AvatarMesh()
        mesh.plate(area < 0 ? outline.reversed() : outline, from: hub ?? middle, depth: depth + bevel, at: Point(0, 0, -depth / 2 - bevel), color: AvatarRGB(color), bevel: bevel)
        return mesh
    }

    static func box(_ width: Float, _ height: Float, _ corner: Float, _ depth: Float, _ color: UInt32) -> AvatarMesh {
        slab(card(width: width, height: height, corner: min(corner, width / 2.02, height / 2.02), pieces: 3), from: .zero, depth: depth, color)
    }

    static func disc(_ radius: Float, _ depth: Float, _ color: UInt32) -> AvatarMesh {
        slab(arc(radius: radius, at: .zero, from: 0, to: 2 * .pi, pieces: 22).dropLast().map { SIMD2($0.x, $0.y) }, from: .zero, depth: depth, color)
    }

    static func heart(_ r: Float, _ depth: Float, _ color: UInt32) -> AvatarMesh {
        let left = curve(SIMD2(0, -r), SIMD2(-1.6 * r, 0.1 * r), SIMD2(-0.9 * r, 1.25 * r), SIMD2(0, 0.45 * r), pieces: 9)
        let right = curve(SIMD2(0, 0.45 * r), SIMD2(0.9 * r, 1.25 * r), SIMD2(1.6 * r, 0.1 * r), SIMD2(0, -r), pieces: 9)
        return slab(left + right, from: SIMD2(0, 0.05 * r), depth: depth, color)
    }

    static func ball(_ radius: Float, _ color: UInt32, squash: Point = Point(1, 1, 1), around: Int = 14, down: Int = 9) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.ball(squash * radius, around: around, down: down, color: AvatarRGB(color))
        return mesh
    }

    static func rope(_ stops: [Point], _ radius: Float, _ color: UInt32, pieces: Int = 14, around: Int = 7) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.tube(Self.bend(stops, pieces: pieces), radius: radius, around: around, color: AvatarRGB(color))
        return mesh
    }

    static func bend(_ stops: [Point], pieces: Int) -> [Point] {
        let last = stops.count - 1
        return (0 ... pieces).map { piece in
            let spot = Float(piece) / Float(pieces) * Float(last)
            let index = min(last - 1, Int(spot))
            let t = spot - Float(index)
            let b = stops[index]
            let c = stops[index + 1]
            let a = index > 0 ? stops[index - 1] : b + b - c
            let d = index + 2 <= last ? stops[index + 2] : c + c - b
            let straight: Point = b * 2 + (c - a) * t
            let near: Point = a * 2 - b * 5
            let far: Point = c * 4 - d
            let bent: Point = (near + far) * (t * t)
            let middle: Point = (b - c) * 3
            let ends: Point = d - a
            let cubic: Point = (middle + ends) * (t * t * t)
            return (straight + bent + cubic) * 0.5
        }
    }

    static func tick(_ r: Float, _ color: UInt32) -> AvatarMesh {
        rope([Point(-0.5 * r, 0.02 * r, 0), Point(-0.14 * r, -0.36 * r, 0), Point(0.56 * r, 0.44 * r, 0)], 0.13 * r, color, pieces: 8, around: 6)
    }

    static func ring(_ radius: Float, _ thickness: Float, _ color: UInt32, arc sweep: Float = 2 * .pi, around: Int = 22, thinned: (Float) -> Float = { _ in 1 }) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.torus(radius, thickness, sweep: sweep, around: around, through: 8, color: linear(AvatarRGB(color)), thinned: thinned)
        return mesh
    }

    static func turnedOnLathe(_ profile: Outline, _ color: UInt32, around: Int = 20, sharp: Bool = false) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.lathe(profile, around: around, sharp: sharp, color: linear(AvatarRGB(color)))
        return mesh
    }

    static func rod(top: Float, bottom: Float, _ height: Float, _ color: UInt32) -> AvatarMesh {
        let h = height / 2
        return turnedOnLathe([SIMD2(0, h), SIMD2(top, h), SIMD2(bottom, -h), SIMD2(0, -h)], color, around: 12, sharp: true)
    }

    func placed(_ x: Float, _ y: Float, _ z: Float = 0, turned angles: Point = .zero, scaled size: Point = Point(1, 1, 1)) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.merge(self, at: Point(x, y, z), turned: angles, scaled: size)
        return mesh
    }

    static func joined(_ parts: [AvatarMesh]) -> AvatarMesh {
        var mesh = AvatarMesh()
        for part in parts { mesh.merge(part) }
        return mesh
    }
}
