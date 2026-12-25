import Foundation

struct AvatarPetalShape: Sendable {
    var length: Double
    var width: Double
    var puff = 0.0
    var curl = 0.0
    var arch = 0.0
    var lean = 0.0
    var twist = 0.0
    var point = 2.0
    var groove = 0.0
    var ridges = 5.0
    var seed = 0.0
    var tones: [AvatarRGB]
}

struct AvatarRay: Sendable {
    let angle: Double
    let reach: Double
    let kind: Int
}

enum AvatarFlower {
    static let size = SIMD3(1.13, 1.13, 0.98)
    static let reach = 0.86
    static let rays: [AvatarRay] = [
        (0.147, 1.88, 0), (0.51, 1.82, 0), (0.822, 1.73, 0), (1.193, 1.76, 0), (1.599, 1.79, 1), (1.972, 1.9, 1), (2.266, 1.95, 1),
        (2.574, 1.98, 2), (2.88, 1.93, 2), (3.193, 1.84, 2), (3.544, 1.85, 2), (3.869, 1.89, 1), (4.207, 1.88, 1), (4.542, 1.97, 3),
        (4.898, 2.01, 3), (5.233, 2.09, 3), (5.516, 2.1, 3), (5.798, 2.08, 3), (6.112, 1.96, 1),
    ].map { AvatarRay(angle: $0.0, reach: $0.1, kind: $0.2) }
    static let kinds: [(width: Double, point: Double, lean: Double, curl: Double, puff: Double)] = [
        (0.385, 4.2, 0, 0.08, 0.27), (0.385, 2.7, 0.05, 0.06, 0.24), (0.385, 2.5, -0.05, 0.14, 0.25), (0.39, 2.3, -0.2, 0.04, 0.24),
    ]
    static let petalTones = [AvatarRGB(0x8F2A04), AvatarRGB(0xFCBC1E), AvatarRGB(0xFFE04A), AvatarRGB(0xC87206)]
    static let lowTones = [AvatarRGB(0x7C2602), AvatarRGB(0xB85806), AvatarRGB(0xE08A10), AvatarRGB(0x8A3603)]
    static let leafTones = [AvatarRGB(0x1A5A22), AvatarRGB(0x3A9236), AvatarRGB(0x74C052), AvatarRGB(0xA2D884)]
    static let bractTones = [AvatarRGB(0x2F6A22), AvatarRGB(0x4F8F30), AvatarRGB(0x78B44C)]
    static let bractCount = 13

    static func smooth(_ value: Double) -> Double { AvatarMotion.ease(value) }
    private static func bump(_ x: Double, _ y: Double, _ radius: Double) -> Double { exp(-(x * x + y * y) / (radius * radius)) }

    static func petal(_ index: Int) -> AvatarMesh {
        let ray = rays[index]
        let kind = kinds[ray.kind]
        let v = Double(index)
        return plump(AvatarPetalShape(
            length: ray.reach * 1.13 - reach + 0.05, width: kind.width + 0.012 * sin(v * 5), puff: kind.puff, curl: kind.curl, arch: 0.12,
            lean: kind.lean * (0.8 + 0.3 * sin(v * 3)), twist: 0.4 * sin(v * 7), point: kind.point, groove: 0.026, ridges: 9, seed: 0.4 + v * 0.9, tones: petalTones
        ), columns: 40, rows: 18)
    }

    static func backPetal(_ index: Int) -> AvatarMesh {
        let v = Double(index)
        return plump(AvatarPetalShape(
            length: 0.92 + v * 0.05, width: 0.3, puff: 0.08, curl: -0.1, arch: 0.02, lean: index == 0 ? -0.05 : 0.05, twist: 0.2, seed: v, tones: lowTones
        ), columns: 12, rows: 10)
    }

    static func tone(_ colors: [SIMD4<Float>], along t: Double) -> SIMD4<Float> {
        t < 0.5 ? AvatarMesh.mixed(colors[0], colors[1], smooth((t - 0.18) / 0.4)) : AvatarMesh.mixed(colors[1], colors[2], smooth((t - 0.5) / 0.42))
    }

    static func plump(_ shape: AvatarPetalShape, columns: Int, rows: Int) -> AvatarMesh {
        let tones = shape.tones.map(AvatarMesh.linear)
        let pi = Double.pi
        return AvatarMesh.sheet(columns: columns, rows: rows) { u, along in
            let t = 1 - pow(1 - along, 1.3)
            let swell = 0.62 + 0.38 * smooth(t / 0.5)
            let taper = max(0, (t - 0.42) / 0.58)
            let tip = pow(max(0, 1 - pow(taper, shape.point)), 0.78)
            let around = u * 1.5
            let wave = u + 0.05 * sin(t * 7 + shape.seed * 3)
            let lane = abs(sin((wave + 1) * 0.5 * pi * shape.ridges + shape.seed))
            let live = smooth((t - 0.22) / 0.4) * (1 - smooth((t - 0.72) / 0.24)) * (1 - pow(abs(u), 6))
            let lineNumber = ((wave + 1) * 0.5 * shape.ridges + shape.seed / pi).rounded(.down)
            let groove = pow(1 - lane, 1.6) * live * (0.35 + 0.65 * abs(sin(lineNumber * 12.9 + shape.seed * 7)))
            let thick = shape.puff * sin(pi * min(0.97, 0.16 + 0.81 * t)) * (0.3 + 0.7 * tip) * min(1, tip * 3)
            let bow = shape.curl * t * t + shape.arch * sin(pi * t) + shape.twist * u * t * 0.2 * tip
            let point = SIMD3(
                Float(shape.width * swell * tip * sin(around) + shape.lean * t * t),
                Float(t * shape.length),
                Float(thick * cos(around) - groove * shape.groove + bow)
            )
            let base = AvatarMesh.mixed(tone(tones, along: t), tones[3], groove * 0.4)
            let edge = 0.5 * smooth((abs(u) - 0.7) / 0.3) * (1 - smooth((t - 0.6) / 0.35))
            return (point, AvatarMesh.mixed(base, tones[3], edge))
        }
    }

    static func leaf() -> AvatarMesh {
        let tones = leafTones.map(AvatarMesh.linear)
        let pi = Double.pi
        let length = 1.16
        return AvatarMesh.sheet(columns: 32, rows: 36) { u, t in
            let b = abs(u)
            let saw = (t * 15).truncatingRemainder(dividingBy: 1)
            let teeth = 1 + 0.07 * smooth((b - 0.8) / 0.2) * (saw - 0.5) * (t > 0.1 && t < 0.93 ? 1 : 0)
            let w = 0.7 * 1.62 * pow(max(0, t + 0.012), 0.4) * pow(1 - t, 0.82) * teeth
            let lane = abs(sin(pi * (t - 0.34 * b) * 5.2))
            let vein = pow(1 - lane, 5) * smooth((1 - b) / 0.35) * (1 - smooth((t - 0.75) / 0.2))
            let middle = exp(-b * b * 190) * (1 - 0.6 * t)
            let pillow = pow(lane, 0.7) * (1 - b * b) * smooth(b / 0.2) * (1 - t)
            let cup = 0.32 * w * pow(b, 0.9) - 0.6 * w * b * b * b
            let point = SIMD3(
                Float(u * w),
                Float(t * length - 0.24 * length * b * b * exp(-t * 5.5)),
                Float(cup + 0.014 * pillow - 0.03 * middle - 0.2 * t * t + 0.12 * sin(pi * t))
            )
            var color = AvatarMesh.mixed(tones[1], tones[2], 0.4 * pillow + 0.35 * t)
            color = AvatarMesh.mixed(color, tones[0], 0.5 * smooth((0.16 - t) / 0.16))
            color = AvatarMesh.mixed(color, tones[3], 0.75 * max(vein, middle))
            return (point, AvatarMesh.mixed(color, tones[2], 0.5 * smooth((b - 0.86) / 0.14)))
        }
    }

    static func bracts() -> AvatarMesh {
        let tones = bractTones.map(AvatarMesh.linear)
        let pi = Double.pi
        let blade = AvatarMesh.sheet(columns: 6, rows: 8) { u, t in
            let half = 0.2 * pow(sin(pi * min(t * 0.9 + 0.1, 1)), 0.62) * (1 - 0.1 * t) * (t < 0.08 ? 0.55 + t * 5.6 : 1)
            let color = t < 0.35 ? AvatarMesh.mixed(tones[0], tones[1], t / 0.35) : AvatarMesh.mixed(tones[1], tones[2], (t - 0.35) / 0.65)
            return (SIMD3(Float(u * half), Float(t * 0.55), Float(0.06 * u * u * (0.3 + t) + 0.04 * (1 - u * u) * sin(pi * t) - 0.06 * t * t)), color)
        }.placed(0, 0.8, -0.05, turned: SIMD3(-0.55, 0, 0))
        return AvatarMesh.joined((0 ..< bractCount).map { index in
            blade.placed(0, 0, -0.34, turned: SIMD3(0, 0, Float(Double(index) / Double(bractCount) * pi * 2 + 0.11)))
        })
    }

    static func calyx() -> AvatarMesh {
        AvatarMesh.ball(1, 0x4C9A2C, squash: SIMD3(1.02, 1.02, 0.62), around: 24, down: 16).placed(0, 0, -0.02)
    }

    private static func relief(_ x: Double, _ y: Double, joy: Double, purse: Double) -> Double {
        let cheeks = [-1.0, 1].reduce(0) { $0 + (0.045 + 0.085 * joy) * bump(x - $1 * 0.58, y + 0.16 - 0.04 * joy, 0.2) }
        return 0.2 * bump(x, (y + 0.1) * 0.95, 0.27) + cheeks + 0.09 * purse * bump(x, y + 0.42, 0.2) + 0.035 * bump(x, y + 0.7, 0.24)
    }

    static func skin(joy: Double = 0, purse: Double = 0, grow: Double = 1, front: Bool = false) -> AvatarMesh {
        let light = AvatarMesh.linear(AvatarRGB(0xFBD02A))
        let warm = AvatarMesh.linear(AvatarRGB(0xF2B81E))
        let deep = AvatarMesh.linear(AvatarRGB(0x9C3A04))
        let shade = AvatarMesh.linear(AvatarRGB(0xBF6604))
        return AvatarMesh.globe(around: front ? 56 : 72, down: front ? 40 : 48, front: front) { d in
            let full = (d.z < 0 ? -1 : 1) * pow(abs(d.z), 0.86)
            let out = d.z > 0 ? relief(d.x, d.y, joy: joy, purse: purse) * smooth(d.z / 0.4) : 0
            let chub = 1 + 0.02 * exp(-pow((d.y + 0.34) / 0.4, 2))
            let x = d.x * size.x * grow * chub
            let y = d.y * size.y * grow
            let z = full * size.z * grow + out
            let r = hypot(x / size.x, y / size.y)
            var color = AvatarMesh.mixed(light, warm, smooth((r - 0.45) / 0.45))
            color = AvatarMesh.mixed(color, deep, smooth((r - 0.86) / 0.16) * 0.9)
            let aside: Double = x * 0.62 - y * 0.78 + 0.1
            color = AvatarMesh.mixed(color, shade, 0.62 * smooth(aside / 1.15))
            if z < 0.02 { color = deep }
            return (SIMD3(Float(x), Float(y), Float(z)), color, SIMD2(Float((d.x + 1) / 2), Float((1 - d.y) / 2)))
        }
    }
}

enum AvatarEye {
    static let spot = (x: 0.525, y: 0.225)
    static let size = SIMD3(0.275, 0.355, 0.17)
    static let sparks: [(x: Double, y: Double, size: Double)] = [(0.36, 0.22, 0.135), (-0.42, 0.26, 0.06)]

    static func depth() -> Double {
        let nx = spot.x / AvatarFlower.size.x
        let ny = spot.y / AvatarFlower.size.y
        return AvatarFlower.size.z * pow(1 - nx * nx - ny * ny, 0.43) - 0.045
    }

    static func ball() -> AvatarMesh {
        AvatarMesh.globe(around: 32, down: 24) { d in
            let edge = AvatarFlower.smooth((hypot(d.x, d.y) - 0.55) / 0.45)
            let roof = AvatarFlower.smooth((d.y - 0.3) / 0.6)
            let tone = Float(1 - 0.15 * edge - 0.24 * roof)
            return (SIMD3(Float(d.x), Float(d.y), Float(d.z)), SIMD4(tone, tone, Float(1 - 0.1 * edge - 0.16 * roof), 1), SIMD2(Float((d.x + 1) / 2), Float((1 - d.y) / 2)))
        }
    }

    static func shell(_ radius: Float) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.ball(SIMD3(repeating: radius), around: 28, bands: [.init(from: 0, to: 0.5, rings: 9, color: AvatarRGB(0xF9C826))])
        return mesh
    }

    static func brim(_ radius: Float, _ thickness: Float) -> AvatarMesh {
        AvatarMesh.ring(radius, thickness, 0x4A1F10, around: 36) { 0.12 + 0.88 * pow(abs(sin($0)), 1.2) }.placed(0, 0, 0, turned: SIMD3(.pi / 2, 0, 0))
    }
}
