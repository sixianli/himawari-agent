import Foundation

struct AvatarAim: Sendable {
    var open = 0.0
    var wide = 1.0
    var smile = 1.0
    var round = 0.0
    var tongue = 0.25
    var side = 0.0
    var poke = 0.0
    var browA = 0.0
    var browUp = 0.0
    var browTilt = 0.0
    var browSkew = 0.0
    var blush = 0.5
    var arc = 0.0
    var arcDown = 0.0
    var wink = 0.0
    var eyeSize = 1.0
    var tilt = 0.0
    var nod = 0.0
    var ear = 0.0
    var droop = 0.0
    var fold = 0.0
    var halo = 1.0
    var spinSpeed = 0.04
    var lean = 0.0
    var bloom = 0.0
    var glow = 0.0
    var swayX = 0.0
    var swayY = 0.0
    var roll = 0.0
    var yaw = 0.0
    var pitch = 0.0
    var lookX = 0.0
    var lookY = 0.0
}

struct AvatarThingState: Sendable, Equatable {
    var open = 0.0
    var ink = 1.0
    var busy = false
    var ring = false
    var frozen = false
    var done = true
    var time = 0.0
    var taps: AvatarTaps?
}

struct AvatarTaps: Sendable, Equatable {
    static let pace = 5.0

    let index: Int
    let press: Double

    init(at time: Double) {
        let turns = time * Self.pace / (2 * Double.pi)
        index = Int(turns.rounded(.down))
        press = pow(max(0, sin(time * Self.pace)), 2)
    }
}

struct AvatarHandling: Sendable {
    var x = 0.0
    var y = 0.0
    var z = 0.0
    var roll = 0.0
    var turn = 0.0
    var wide = 1.0
    var tall = 1.0
    var size = 1.0
    var lens = 0.0
    var lensAt = (x: 0.0, y: 0.0)
    var pen = 0.0
    var penAt = (x: 0.0, y: 0.0)
    var stamp = 0.0
    var stampHeight = 0.0
    var gust = 0.0
    var back = 0.0
    var spark = 0.0
    var halo = 0.0
    var given = 0.0
    var isGone = false
    var look = (x: 0.0, y: -0.8)
}

enum AvatarGrip: Sendable {
    case rest, cup, lift, drum, offer, press, wave, blow, cheek, tap
}

extension AvatarDeed {
    static let study = 2.8

    private static func clamp(_ value: Double) -> Double { min(1, max(0, value)) }
    private static func span(_ value: Double, _ from: Double, _ to: Double) -> Double { AvatarMotion.ease((value - from) / (to - from)) }
    private static func hill(_ u: Double, _ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double { span(u, a, b) * (1 - span(u, c, d)) }
    private static func swell(_ value: Double) -> Double { 0.5 - 0.5 * cos(value * Double.pi * 2) }
    private static func part(_ value: Double) -> Double { value - value.rounded(.down) }

    var grip: AvatarGrip {
        switch self {
        case .find, .read, .list, .edit, .tick, .peek, .rewind: .cup
        case .make: .lift
        case .drop: .blow
        case .send: .wave
        case .tell, .ask: .offer
        case .run: .drum
        case .halt: .press
        case .wait: .cheek
        case .tap: .tap
        }
    }

    var isFlownAway: Bool { self == .send }
    var startsEmpty: Bool { self == .make }

    func handle(_ u: Double, at t: Double, thing s: inout AvatarThingState, _ q: inout AvatarHandling) {
        let pi = Double.pi
        switch self {
        case .find:
            let sweep = u * pi * 3.4
            let live = Self.hill(u, 0, 0.1, 0.74, 0.84)
            let found = sin(pi * Self.span(u, 0.76, 0.96))
            s.open = 0.5 * live
            q.lens = Self.hill(u, 0, 0.09, 0.8, 0.9)
            q.lensAt = (0.3 * sin(sweep) * live, 0.2 * sin(sweep * 2) * live)
            q.y += 0.1 * found
            q.size *= 1 + 0.12 * found
            q.look = (q.lensAt.x * 2.2, -0.75 + q.lensAt.y)
        case .read:
            s.open = Self.hill(u, 0, 0.16, 0.84, 0.98)
            q.y += 0.05 * s.open
            q.size *= 1 + 0.12 * s.open
            q.look = (0.5 * (Self.part(u * 3) * 2 - 1) * s.open, -0.85 - 0.12 * (u * 3).rounded(.down))
        case .list:
            let hop = min(2, (u * 3.3).rounded(.down))
            let way = Self.clamp(u * 3.3 - hop)
            let stops = [-0.52, 0, 0.52, 0.52]
            let e = AvatarMotion.ease(Self.clamp((way - 0.55) / 0.45))
            s.open = 0.6
            s.ink = Self.clamp((hop + way) / 2.6)
            q.x += (stops[Int(hop)] + (stops[Int(hop) + 1] - stops[Int(hop)]) * e) * Self.hill(u, 0, 0.06, 0.92, 1)
            q.y += (hop < 2 ? 0.26 * sin(pi * e) : 0) + 0.05
            q.roll -= hop < 2 ? e * pi * 2 : 0
            q.size *= 0.9
            q.look = (q.x * 1.5, -0.8)
        case .make:
            s.ink = Self.clamp((u - 0.12) / 0.55)
            s.open = Self.hill(u, 0.3, 0.55, 0.9, 1)
            q.size *= [0.02, 0.22, 0.42].reduce(0.34) { size, start in
                size + 0.22 * AvatarMotion.ease(Self.clamp((u - start) / 0.1)) + 0.16 * sin(pi * Self.clamp((u - start) / 0.16))
            }
            q.y += 0.16 * Self.span(u, 0, 0.6)
            q.spark = u < 0.62 ? Self.part(u * 3) : 0
            q.halo = Self.hill(u, 0.5, 0.62, 0.85, 1)
        case .edit:
            let live = Self.hill(u, 0.04, 0.14, 0.78, 0.9)
            s.ink = u < 0.12 ? 1 - u * 6 : 0.28 + 0.72 * Self.clamp((u - 0.12) / 0.62)
            s.open = 0.7 * Self.hill(u, 0, 0.12, 0.9, 1)
            q.pen = live
            q.penAt = (-0.26 + 0.52 * Self.part(u * 3.4) + 0.025 * sin(t * 30), 0.16 - 0.13 * (u * 3.4).rounded(.down) + 0.03 * sin(t * 24))
            q.roll += 0.03 * sin(t * 13) * live
            q.look = (q.penAt.x * 1.4, -0.85)
        case .tick:
            s.ink = Self.clamp(u / 0.3)
            s.done = u > 0.36
            s.open = 0.5 * Self.hill(u, 0, 0.1, 0.9, 1)
            q.stamp = u < 0.22 ? 0 : 1 - Self.span(u, 0.9, 1)
            q.stampHeight = 1 - pow(Self.clamp((u - 0.22) / 0.16), 3)
            let since = (u - 0.38) * Self.study
            if since > 0 {
                let ripple = exp(-since * 5) * sin(since * 20)
                q.wide = 1 + 0.2 * ripple
                q.tall = 1 - 0.22 * ripple
                q.y -= 0.06 * ripple
            }
            q.look = (0.1, u < 0.36 ? -0.1 - u : -0.85)
        case .drop:
            let e = Self.span(u, 0.42, 0.86)
            s.ink = 1 - Self.span(u, 0.1, 0.4)
            q.x += 1.9 * e * e
            q.y += 0.6 * e + 0.12 * sin(u * 20) * e
            q.roll -= 5 * e
            q.size *= (1 - 0.35 * Self.span(u, 0.14, 0.36)) * (1 - 0.75 * e)
            q.wide = 1 - 0.18 * sin(u * 46) * Self.hill(u, 0.12, 0.2, 0.36, 0.42)
            q.gust = Self.hill(u, 0.38, 0.46, 0.74, 0.86)
            q.isGone = u > 0.86
            q.look = (Self.clamp(e * 1.6) * 0.9, -0.7 + e * 0.8)
        case .send:
            s.busy = u > 0.3
            q.given = Self.clamp((u - 0.1) / 0.24)
            q.look = (-0.7, u < 0.34 ? -0.2 : 0.5 + 0.4 * u)
        case .tell:
            let e = pow(Self.clamp((u - 0.34) / 0.5), 2)
            s.busy = true
            s.open = 1
            q.z += 2.9 * e
            q.y += 0.12 * Self.swell(u * 2) * (1 - e) + 0.5 * e
            q.size *= (1 + 0.35 * e) * (1 - Self.span(u, 0.82, 0.88))
            q.isGone = u > 0.88
            q.look = (0, 0)
        case .ask:
            let e = Self.hill(u, 0.02, 0.2, 0.84, 0.98)
            s.busy = true
            s.open = 1
            q.z += 1.1 * e
            q.y += (0.16 + 0.07 * abs(sin(t * 4))) * e
            q.size *= 1 + 0.12 * e
            q.roll += 0.07 * sin(t * 4) * e
            q.look = (0, 0.05)
        case .run:
            let e = Self.hill(u, 0.02, 0.12, 0.88, 1)
            s.busy = true
            s.open = 1
            q.y += 0.07 * abs(sin(t * 7)) * e
            q.roll += 0.05 * sin(t * 7) * e
            q.halo = 0.75 * e
            q.look = (0.12 * sin(t * 3.5), -0.8)
        case .peek:
            s.busy = true
            s.open = 0.6
            q.turn = pi * 2 * Self.span(u, 0.12, 0.82)
            q.y += 0.08 * sin(pi * u)
            q.look = (0.85 * cos(u * pi * 1.1), -0.7)
        case .halt:
            let still = u > 0.36
            let press = sin(pi * Self.clamp((u - 0.34) / 0.12))
            s.busy = !still
            s.ring = !still
            s.frozen = still
            s.open = still ? 0 : 0.8
            q.tall = 1 - 0.3 * press - (still ? 0.08 : 0)
            q.wide = 1 + 0.16 * press
            q.y -= 0.1 * Self.span(u, 0.34, 0.44)
            q.roll += still ? 0.1 * (1 - Self.span(u, 0.9, 1)) : 0
            q.look = (0, -0.85)
        case .wait:
            s.busy = true
            s.ink = 0.4 + 0.3 * sin(t * 2)
            s.open = 0.3
            q.roll += 0.12 * sin(t * 2.4)
            q.look = (0.75 * sin(t * 1.3), 0.55)
        case .tap:
            let taps = AvatarTaps(at: t)
            let e = Self.hill(u, 0, 0.1, 0.92, 1)
            s.open = 1
            s.taps = taps
            q.y += 0.06 - 0.05 * taps.press * e
            q.z -= 0.1 * taps.press * e
            q.roll += (taps.index.isMultiple(of: 2) ? 0.03 : -0.03) * taps.press * e
            q.size *= 1 + 0.1 * e
            q.look = (taps.index.isMultiple(of: 2) ? -0.12 : 0.12, -0.85)
        case .rewind:
            let e = Self.span(u, 0.1, 0.8)
            let around = -e * pi * 4
            let reach = 0.34 * Self.hill(u, 0.06, 0.2, 0.7, 0.84)
            s.ink = 1 - 0.75 * e
            s.open = 0.8
            q.x -= sin(around) * reach
            q.y += (1 - cos(around)) * reach + 0.05
            q.roll += e * pi * 4
            q.size *= 0.92
            q.back = Self.hill(u, 0.06, 0.18, 0.76, 0.88)
            q.look = (-sin(around) * 0.9, -0.5 - cos(around) * 0.4)
        }
    }

    func face(_ u: Double, at t: Double, _ to: inout AvatarAim) {
        let pi = Double.pi
        switch self {
        case .find:
            let found = u > 0.76
            to.round = found ? 0 : 0.75
            to.open = found ? 0.6 : 0.12
            to.browUp = found ? 1 : 0.5
            to.browSkew = found ? 0 : 0.5
            to.eyeSize = found ? 1.14 : 1.08
            to.blush = found ? 1 : 0.6
            to.swayX = found ? 0 : 0.1 * sin(u * pi * 3.4)
        case .read:
            to.open = 0.05
            to.smile = 0.95
            to.pitch = 0.16
            to.browUp = 0.35
            to.roll = 0.05
        case .list:
            let beat = max(0, sin(u * 3.3 * pi * 2 + 0.6))
            to.open = 0.32 * beat
            to.round = 0.5 * beat
            to.nod = 0.05 * beat
            to.browUp = 0.5
        case .make:
            let made = u > 0.55
            to.open = made ? 0.7 : 0.18
            to.round = made ? 0 : 0.6
            to.tongue = 0.6
            to.arc = made ? 1 : 0
            to.blush = 1
            to.browUp = 0.7
            to.bloom = made ? 0.8 : 0.1
            to.swayY = 0.05 * sin(u * 18)
        case .edit:
            to.poke = u < 0.8 ? 1 : 0
            to.side = 0.4
            to.browA = 0.7
            to.smile = 0.8
            to.roll = -0.1
            to.pitch = 0.12
        case .tick:
            let hit = u > 0.38
            to.arc = hit ? 1 : 0
            to.open = hit ? 0.5 : 0.1
            to.blush = hit ? 1 : 0.6
            to.nod = hit ? 0.09 * Self.swell((u - 0.38) * 4.5) : 0
            to.eyeSize = hit ? 1 : 1.12
            to.browUp = 0.6
        case .drop:
            let blowing = u > 0.36 && u < 0.8
            to.round = blowing ? 1 : 0.2
            to.open = blowing ? 0.34 : 0.05
            to.browA = 0.6
            to.smile = u > 0.82 ? 1 : 0.25
            to.swayX = blowing ? 0.16 : u < 0.36 ? -0.14 : 0
            to.yaw = blowing ? 0.3 : -0.1
            to.blush = 0.8
        case .send:
            let waving = u > 0.36
            to.open = waving ? 0.55 : 0.2
            to.tongue = 0.5
            to.browUp = 0.8
            to.blush = 1
            to.roll = waving ? 0.1 + 0.07 * sin(u * 22) : 0
            to.swayX = waving ? -0.12 : 0.05
            to.arc = u > 0.72 ? 1 : 0
        case .tell:
            to.open = u < 0.8 ? 0.3 + 0.3 * sin(u * 40) : 0.2
            to.wide = 1
            to.browUp = 0.8
            to.blush = 0.9
            to.eyeSize = 1.08
            to.pitch = -0.05
            to.roll = 0.08 * sin(u * 14)
        case .ask:
            to.open = 0.1
            to.smile = 0.9
            to.browUp = 1
            to.browTilt = 0.25
            to.eyeSize = 1.16
            to.blush = 1
            to.tilt = 0.2
            to.lean = 0.7
            to.swayX = 0.1
        case .run:
            let beat = sin(t * 3.5)
            to.open = 0.24 + 0.12 * sin(t * 7)
            to.smile = 1.15
            to.browA = 0.35
            to.eyeSize = 1.06
            to.swayX = 0.1 * beat
            to.roll = -0.09 * beat
            to.swayY = 0.06 * abs(beat)
            to.blush = 0.9
        case .peek:
            let side = cos(u * pi * 1.1)
            to.swayX = -0.26 * side
            to.roll = 0.2 * side
            to.yaw = 0.14 * side
            to.browSkew = 0.9
            to.open = 0.08
            to.round = 0.4
            to.pitch = 0.12
        case .halt:
            let done = u > 0.4
            to.open = done ? 0 : 0.12
            to.smile = done ? 0.55 : 0.2
            to.browA = done ? 0.1 : 0.9
            to.arcDown = done && u < 0.76 ? 1 : 0
            to.nod = done ? 0.1 * Self.swell((u - 0.4) * 3) : 0
            to.swayY = done ? -0.08 : 0.04
        case .wait:
            to.smile = 0.6
            to.side = 0.5
            to.swayX = 0.14 * sin(t * 1.6)
            to.roll = 0.1 * sin(t * 1.6)
            to.browUp = 0.5
        case .tap:
            let taps = AvatarTaps(at: t)
            to.open = 0.06 + 0.1 * taps.press
            to.round = 0.35
            to.smile = 0.95
            to.browUp = 0.45
            to.eyeSize = 1.08
            to.pitch = 0.14
            to.nod = 0.05 * taps.press
            to.roll = taps.index.isMultiple(of: 2) ? 0.05 : -0.05
            to.blush = 0.7
        case .rewind:
            let e = Self.hill(u, 0.1, 0.25, 0.7, 0.85)
            to.open = 0.2 * e
            to.round = 0.8 * e
            to.roll = 0.24 * e
            to.swayX = -0.12 * e
            to.browUp = 0.7
            to.eyeSize = 1.08
            to.spinSpeed = 0.5 * e
            to.smile = 0.9
        }
    }
}
