import Foundation

struct AvatarArmPose: Sendable, Equatable {
    var shoulder: AvatarPoint
    var out: Double
    var forward: Double
    var length: Double
    var wrist: AvatarPoint
    var leaf: Double
}

struct AvatarArm: Sendable {
    static let length = 0.62
    static let springs: [WritableKeyPath<AvatarArm, AvatarSpring> & Sendable] = [\.out, \.forward, \.bend, \.tip, \.turn, \.reach, \.up]

    let side: Double
    private var out = Self.spring(1.15)
    private var forward = Self.spring(0)
    private var bend = Self.spring(0.35)
    private var tip = Self.spring(0)
    private var turn = Self.spring(0)
    private var reach = Self.spring(0)
    private var up = Self.spring(0)

    init(side: Double) {
        self.side = side
    }

    private static func spring(_ value: Double) -> AvatarSpring { AvatarSpring.calm(value, 90, ratio: 0.8) }

    private mutating func want(_ out: Double, _ forward: Double, _ bend: Double, _ tip: Double, _ turn: Double, _ reach: Double = 0, raised: Bool = true) {
        self.out.to = out
        self.forward.to = forward
        self.bend.to = bend
        self.tip.to = tip
        self.turn.to = turn
        self.reach.to = reach
        up.to = raised ? 1 : 0
    }

    mutating func step(_ dt: Double) {
        for path in Self.springs { self[keyPath: path].step(dt) }
    }

    mutating func settle() {
        for path in Self.springs { self[keyPath: path].settle() }
    }

    mutating func aim(_ mood: AvatarMood, treat: AvatarTreat?, grip: AvatarGrip, time t: Double, moodTime st: Double, still: Bool) {
        let s = side
        let w: (Double, Double) -> Double = { still ? 0 : sin(t * $0 + $1) }
        switch (mood, treat) {
        case (.idle, .cheeks?): want(1.02, 0.86, -0.62 + 0.05 * w(5, 0), -0.85, -0.3, 0.75)
        case (.idle, .hello?) where s < 0: want(1, 0.62, -0.75 + 0.4 * w(9, 0), -0.55, 0, 1)
        case (.idle, .hello?): want(1, 0.3, 0.9, 0.4, 0, raised: false)
        case (.idle, .dance?): want(0.95 + 0.32 * w(4.8, s * 1.5), 0.55, 0.15 + 0.4 * w(4.8, s * 1.5 - 0.7), 0, 0)
        case (.idle, .giggle?): want(0.62 + 0.05 * w(9, 0), 1, -0.35, -0.5, 0, 0.1)
        case (.listening, _) where s > 0: want(0.72 + 0.03 * w(2.4, 0), 0.72, -0.55, -0.35, -0.5)
        case (.thinking, _) where s > 0: want(0.42 + 0.03 * w(1.6, 0), 1.02, -0.75, -0.62, 0.1)
        case (.preparing, _): want(0.95 + 0.12 * w(3, s), 0.35, 0.1 + 0.12 * w(3, s + 0.6), 0.2, 0)
        case (.working, _): hold(grip, w)
        case (.answering, _): want(0.98 + 0.13 * w(2.1, s * 1.2), 0.3 + 0.1 * w(1.7, s), 0.2 + 0.2 * w(2.1, s * 1.2 - 0.7), 0.15, 0)
        case (.waiting, _) where s < 0: want(1, 0.62, -0.7 + 0.3 * w(6.2, 0), -0.55, 0, 0.9)
        case (.finished, _): want(1 + 0.1 * w(8, 0), 0.62, -0.5 + 0.25 * w(8, s * 0.8), -0.5, 0, 0.9)
        case (.stopped, _) where s > 0: want(0.62, 1, -0.72 + 0.12 * w(3, 0) * exp(-st), -0.75, 0.1, 0.55)
        case (.stopped, _): want(1.2, 0.3, 0.5, 0.3, 0)
        case (.failed, _): want(1.75, 0.1, 0.75, 0.3, 0)
        case (.offline, _): want(1.5 + 0.03 * w(1.25, 0), 0.15, 0.7, 0.3, 0)
        default:
            if s > 0 {
                want(0.75 + 0.04 * w(1.3, s), 0.25, 0.95 + 0.06 * w(1.3, s - 0.7), 0.5, 0, raised: false)
            } else {
                want(0.85 + 0.04 * w(1.3, s), 0.35, 1.4 + 0.06 * w(1.3, s - 0.7), 0.5, 0, raised: false)
            }
        }
    }

    private mutating func hold(_ grip: AvatarGrip, _ w: (Double, Double) -> Double) {
        switch grip {
        case .lift: want(0.8, 0.95 + 0.06 * w(6, 0), -0.62, -0.35, -0.4, 0.12)
        case .drum: want(0.86, 1 + 0.16 * w(7, side * 1.57), -0.42 + 0.16 * w(7, side * 1.57), -0.2, -0.4)
        case .offer: want(0.74, 1.16, -0.34, -0.05, -0.3, 0.3)
        case .press where side > 0: want(0.5, 1.12, -1, -0.5, 0, 0.35)
        case .wave where side > 0: want(1, 0.62, -0.75 + 0.42 * w(9, 0), -0.55, 0, 1)
        case .wave: want(0.95, 0.8, -0.2, -0.2, 0, 0.2)
        case .blow: want(0.95, 0.75, -0.72, -0.7, -0.2, 0.6)
        case .cheek where side > 0: want(0.42 + 0.03 * w(1.6, 0), 1.02, -0.75, -0.62, 0.1, 0.2)
        case .tap where side > 0:
            let press = max(0, w(AvatarTaps.pace, 0))
            want(0.56, 1.02 + 0.2 * press, -0.95 + 0.3 * press, -0.5 + 0.2 * press, 0, 0.35)
        case .cup, .press, .cheek, .tap: want(0.85, 1, -0.5, -0.2, -0.5)
        case .rest: want(1, 0.35, 0.25, 0.3, 0)
        }
    }

    func pose(leanX: Double, leanY: Double) -> AvatarArmPose {
        let follow = AvatarMotion.ease((3.1 - 1.98) / 2.4)
        let raised = min(1, max(0, up.x))
        let long = 1 + 0.6 * max(0, reach.x)
        let height = side < 0 ? -3.3 + 1.32 * raised : -2.5 + 0.52 * raised
        return AvatarArmPose(
            shoulder: AvatarPoint(side * 0.1 + 0.03 + leanX * follow, height + leanY * follow, -0.05),
            out: -side * out.x,
            forward: forward.x,
            length: long,
            wrist: AvatarPoint(tip.x, side * turn.x, -side * bend.x),
            leaf: (1 + (side < 0 ? 0.75 : 0.15) * (1 - raised)) / long
        )
    }
}

enum AvatarPlant {
    static let foot = SIMD3<Float>(0, -3.1, -0.25)
    static let height = 2.6
    static let stalk: [SIMD3<Float>] = [SIMD3(0, -0.5, -0.4), SIMD3(0.02, -1.5, -0.3), SIMD3(0.05, -2.6, -0.24), SIMD3(0, -3.8, -0.26), SIMD3(-0.08, -5.4, -0.3)]

    static func stem() -> AvatarMesh {
        let low = AvatarMesh.linear(AvatarRGB(0x5FAE30))
        let high = AvatarMesh.linear(AvatarRGB(0x2F7D1E))
        let line = AvatarMesh.bend(stalk, pieces: 40).filter { $0.y > foot.y - 0.3 }.map { $0 - foot }
        return tinted(line, radius: 0.165, around: 14, low, high, from: -2.5 - foot.y, to: -1.5 - foot.y)
    }

    static func arm(side: Float) -> AvatarMesh {
        let length = Float(AvatarArm.length)
        let line = AvatarMesh.bend([SIMD3(0, -0.06, 0), SIMD3(-side * 0.08, length / 2, 0.05), SIMD3(0, length, 0)], pieces: 12)
        return tinted(line, radius: 0.07, around: 8, AvatarMesh.linear(AvatarRGB(0x5FAE38)), AvatarMesh.linear(AvatarRGB(0x8FD057)), from: 0, to: length)
    }

    private static func tinted(_ line: [SIMD3<Float>], radius: Float, around: Int, _ low: SIMD4<Float>, _ high: SIMD4<Float>, from: Float, to: Float) -> AvatarMesh {
        var mesh = AvatarMesh()
        mesh.tube(line, radius: radius, around: around, color: AvatarLook.paper)
        mesh.paint { AvatarMesh.mixed(low, high, AvatarMotion.ease(Double(($0.y - from) / (to - from)))) }
        return mesh
    }
}
