import Foundation

public enum AvatarMood: String, CaseIterable, Sendable {
    case idle
    case listening
    case preparing
    case thinking
    case working
    case answering
    case waiting
    case finished
    case failed
    case offline

    var showsSymbol: Bool { self != .idle && self != .working }
}

struct AvatarSpring: Sendable {
    var x: Double
    var v: Double = 0
    var to: Double
    let k: Double
    let d: Double

    init(_ value: Double, _ stiffness: Double, _ damping: Double) {
        x = value
        to = value
        k = stiffness
        d = damping
    }

    static func calm(_ value: Double, _ stiffness: Double, ratio: Double = 0.95) -> AvatarSpring {
        AvatarSpring(value, stiffness, 2 * ratio * stiffness.squareRoot())
    }

    mutating func step(_ dt: Double) {
        v += ((to - x) * k - v * d) * dt
        x += v * dt
    }

    mutating func settle() {
        x = to
        v = 0
    }
}

struct AvatarRandom: Sendable {
    private var state: UInt64

    init(seed: UInt64) {
        state = seed
    }

    mutating func next() -> Double {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        z ^= z >> 31
        return Double(z >> 11) / Double(1 << 53)
    }

    mutating func pick<T>(_ items: [T]) -> T {
        items[min(items.count - 1, Int(next() * Double(items.count)))]
    }
}

public struct AvatarFeatures: Sendable, Hashable {
    public var open: Double
    public var wide: Double
    public var smile: Double
    public var round: Double
    public var tongue: Double
    public var cat: Double
    public var side: Double
    public var poke: Double
    public var browA: Double
    public var browUp: Double
    public var browTilt: Double
    public var browLeft: Double
    public var browRight: Double
    public var browShift: Double
    public var blush: Double
    public var arc: Double
    public var arcDown: Double

    static let browSteps = 4.0

    public func snapped(steps: Double) -> AvatarFeatures {
        let snap: (Double) -> Double = { ($0 * steps).rounded() / steps }
        let fine: (Double) -> Double = { ($0 * steps * Self.browSteps).rounded() / (steps * Self.browSteps) }
        return AvatarFeatures(
            open: snap(open), wide: snap(wide), smile: snap(smile), round: snap(round), tongue: snap(tongue),
            cat: snap(cat), side: snap(side), poke: snap(poke), browA: snap(browA), browUp: snap(browUp),
            browTilt: snap(browTilt), browLeft: fine(browLeft), browRight: fine(browRight), browShift: fine(browShift),
            blush: snap(blush), arc: snap(arc), arcDown: snap(arcDown)
        )
    }
}

public struct AvatarPetal: Sendable, Equatable {
    public var scale: Double
    public var tilt: Double
}

public struct AvatarMote: Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var size: Double
}

public struct AvatarRipple: Sendable, Equatable {
    public var scale: Double
    public var opacity: Double
}

public struct AvatarLight: Sendable {
    public var halo: Double
    public var haloScale: Double
    public var ripples: [AvatarRipple]
    public var motes: [AvatarMote]
    public var sun: Double
    public var sunTurn: Double
    public var sunScale: Double
    public var sunMotes: [AvatarMote]

    var isDark: Bool {
        halo <= 0.01 && sun <= 0.01 && ripples.allSatisfy { $0.opacity <= 0.01 }
            && motes.allSatisfy { $0.size <= 0.01 } && sunMotes.allSatisfy { $0.size <= 0.005 }
    }
}

public struct AvatarPose: Sendable {
    public var mood: AvatarMood
    public var time: Double
    public var moodTime: Double
    public var face: AvatarFeatures
    public var rootY: Double
    public var rootRotation: (x: Double, y: Double)
    public var bodyScale: (x: Double, y: Double)
    public var bodyRotation: (x: Double, z: Double)
    public var frontSpin: Double
    public var backSpin: Double
    public var petals: [AvatarPetal]
    public var backPetals: [AvatarPetal]
    public var headRotation: (x: Double, y: Double, z: Double)
    public var headZ: Double
    public var look: (x: Double, y: Double)
    public var eyeSize: Double
    public var eyeOpenness: Double
    public var nose: (x: Double, y: Double, width: Double, height: Double)
    public var light: AvatarLight
    public var symbolY: Double
    var bodyLift: Double
    var bodyShrink: Double
    var errand: AvatarErrandPose?
}

public final class AvatarMotion {
    public static let petalCount = 21
    public static let bractCount = 13
    public static let framesPerSecond = 30
    static let sunMoteSeeds: [(x: Double, size: Double, delay: Double)] = [
        (1.5, 0.42, 0), (-1.55, 0.36, 0.17), (1.05, 0.3, 0.34), (-0.95, 0.36, 0.5), (1.75, 0.28, 0.66), (-1.8, 0.3, 0.82), (0.45, 0.24, 0.25), (-0.4, 0.26, 0.6),
    ]
    static let moteCount = 6
    static let rippleCount = 3

    static func jitter(_ k: Double) -> Double {
        sin(k * 78.233) * 0.5
    }

    static func petalAngle(_ i: Int) -> Double {
        Double(i) / Double(petalCount) * Double.pi * 2 + jitter(Double(i)) * 0.08
    }

    static func petalBase(_ i: Int) -> Double {
        -0.2 + jitter(Double(i + 3)) * 0.12
    }

    static func petalTwist(_ i: Int) -> Double {
        jitter(Double(i + 7)) * 0.35
    }

    static func petalLength(_ i: Int) -> Double {
        1 + jitter(Double(i + 11)) * 0.12
    }

    static func backTwist(_ i: Int) -> Double {
        jitter(Double(i + 13)) * 0.3
    }

    public private(set) var mood: AvatarMood
    private var errand = AvatarErrand()
    private var random: AvatarRandom
    private var clock = 0.0
    private var moodAt = 0.0
    private var spin = 0.0
    private var blinkAt = 1.5
    private var blinkUntil = 0.0
    private var nextMicro = 2.5
    private var micro: String?
    private var microUntil = 0.0
    private var nextViseme = 0.0
    private var viseme: [Double] = [0, 1, 0, 0]

    private var open = AvatarSpring.calm(0, 260, ratio: 0.8)
    private var wide = AvatarSpring.calm(1, 200)
    private var smile = AvatarSpring.calm(0.6, 160)
    private var round = AvatarSpring.calm(0, 220)
    private var tongue = AvatarSpring.calm(0, 140)
    private var cat = AvatarSpring.calm(0, 120)
    private var side = AvatarSpring.calm(0, 90)
    private var poke = AvatarSpring.calm(0, 120)
    private var browA = AvatarSpring.calm(0, 110, ratio: 0.8)
    private var browUp = AvatarSpring.calm(0, 140, ratio: 0.75)
    private var browTilt = AvatarSpring.calm(0, 120, ratio: 0.8)
    private var browSkew = AvatarSpring.calm(0, 110, ratio: 0.8)
    private var browLift = AvatarSpring.calm(0, 260, ratio: 0.7)
    private var blush = AvatarSpring.calm(0.55, 60)
    private var arc = AvatarSpring.calm(0, 480)
    private var arcDown = AvatarSpring.calm(0, 140)
    private var lookX = AvatarSpring.calm(0, 160)
    private var lookY = AvatarSpring.calm(0, 160)
    private var lid = AvatarSpring(1, 300, 26)
    private var eyeSize = AvatarSpring.calm(1, 160)
    private var hop = AvatarSpring(0, 220, 14)
    private var squash = AvatarSpring.calm(0, 260, ratio: 0.75)
    private var tilt = AvatarSpring.calm(0, 70)
    private var nod = AvatarSpring.calm(0, 90)
    private var ear = AvatarSpring.calm(0, 60)
    private var droop = AvatarSpring.calm(0, 60)
    private var fold = AvatarSpring.calm(0, 30)
    private var halo = AvatarSpring.calm(0, 40)
    private var spinSpeed = AvatarSpring(0.05, 20, 8)
    private var lean = AvatarSpring.calm(0, 80)
    private var bloom = AvatarSpring.calm(0, 120, ratio: 0.8)
    private var glow = AvatarSpring.calm(0, 60)
    private var rotX = AvatarSpring.calm(0, 40)
    private var rotY = AvatarSpring.calm(0, 40)

    public init(mood: AvatarMood = .idle, seed: UInt64 = UInt64.random(in: 1 ... UInt64.max)) {
        self.mood = mood
        random = AvatarRandom(seed: seed)
    }

    public func carry(_ cargo: AvatarCargo) {
        errand.want(cargo)
    }

    public func set(_ next: AvatarMood) {
        guard next != mood else { return }
        mood = next
        moodAt = clock
        micro = nil
        switch next {
        case .finished:
            hop.v = 6
            bloom.v = 3
        case .failed:
            droop.v = 2
        default:
            break
        }
    }

    public func settled() -> AvatarPose {
        errand.settle(working: mood == .working)
        let follow = aim(clock, moodTime: 1)
        lookX.to = follow.x
        lookY.to = follow.y
        lid.to = 1
        rotX.to = 0
        rotY.to = 0
        for path in Self.springs { self[keyPath: path].settle() }
        hop.settle()
        squash.settle()
        return pose(moodTime: 1)
    }

    public func step(_ seconds: Double) -> AvatarPose {
        let dt = min(0.05, max(0, seconds))
        clock += dt
        let t = clock
        let st = t - moodAt
        errand.advance(dt, working: mood == .working)
        if mood == .idle, t > nextMicro {
            browLift.v += 2
            micro = random.pick(["grin", "hum", "tilt", "look", "wiggle", "brow"])
            microUntil = t + 0.9 + random.next() * 0.8
            nextMicro = t + 3 + random.next() * 3
        }
        if micro != nil, t > microUntil { micro = nil }
        let target = aim(t, moodTime: st)
        lookX.to = target.x
        lookY.to = target.y
        if mood != .offline, mood != .finished, t > blinkAt {
            blink()
            browLift.v += 1.2
        }
        lid.to = t < blinkUntil ? 0.06 : 1
        rotY.to = 0.12 * Self.wave(t, 0.4)
        rotX.to = 0.05 * Self.wave(t, 0.3)
        hop.to = 0
        squash.to = 0
        for path in Self.springs { self[keyPath: path].step(dt) }
        hop.step(dt)
        squash.step(dt)
        if hop.x < 0 {
            hop.x = 0
            if hop.v < -1 { squash.v -= hop.v * 0.5 }
            hop.v = 0
        }
        spin += spinSpeed.x * dt
        return pose(moodTime: st)
    }

    nonisolated(unsafe) private static let springs: [ReferenceWritableKeyPath<AvatarMotion, AvatarSpring>] = [
        \.open, \.wide, \.smile, \.round, \.tongue, \.cat, \.side, \.poke, \.browA, \.browUp, \.browTilt, \.browSkew, \.browLift,
        \.blush, \.arc, \.arcDown, \.lookX, \.lookY, \.lid, \.eyeSize, \.tilt, \.nod, \.ear, \.droop, \.fold, \.halo, \.spinSpeed,
        \.lean, \.bloom, \.glow, \.rotX, \.rotY,
    ]

    static func wave(_ t: Double, _ speed: Double, _ phase: Double = 0) -> Double {
        sin(t * speed + phase)
    }

    static func ease(_ t: Double) -> Double {
        let c = min(1, max(0, t))
        return c * c * (3 - 2 * c)
    }

    private func blink() {
        blinkUntil = clock + 0.14
        blinkAt = clock + 2.2 + random.next() * 3.2
        if random.next() < 0.22 { blinkAt = clock + 0.28 }
    }

    private func aim(_ t: Double, moodTime st: Double) -> (x: Double, y: Double) {
        open.to = 0.28
        wide.to = 0.9
        smile.to = 0.95
        round.to = 0
        tongue.to = 0.25
        cat.to = 0
        side.to = 0
        poke.to = 0
        browA.to = 0
        browUp.to = 0
        browTilt.to = 0
        browSkew.to = 0
        blush.to = 0.5
        arc.to = 0
        arcDown.to = 0
        eyeSize.to = 1
        tilt.to = 0
        nod.to = 0
        droop.to = 0
        ear.to = 0
        glow.to = 0
        fold.to = 0
        halo.to = mood == .idle || mood == .finished ? 0 : 1
        spinSpeed.to = 0.04
        lean.to = 0
        bloom.to = 0
        let w = Self.wave
        switch mood {
        case .idle:
            tilt.to = 0.05 * w(t, 0.7, 0)
            switch micro {
            case "grin"?:
                open.to = 0.42; smile.to = 1; tongue.to = 0.6; cat.to = 0; blush.to = 0.8
            case "hum"?:
                open.to = 0.12; round.to = 0.85; wide.to = 0.8; cat.to = 0
            case "tilt"?:
                tilt.to = -0.16; smile.to = 0.85; browA.to = 0.6; browUp.to = 0.4
            case "look"?:
                return (sin(t * 1.3) > 0 ? 0.9 : -0.9, 0.3)
            case "brow"?:
                browSkew.to = sin(t * 0.37) > 0 ? 1 : -1; browUp.to = 0.3; smile.to = 1
            case "wiggle"?:
                side.to = 0.9 * (sin(t * 3) >= 0 ? 1 : -1); smile.to = 0.75; cat.to = 0
            default:
                break
            }
            return (0.25 * w(t, 0.37, 0) + 0.15 * (w(t, 0.9, 0) >= 0 ? 1 : -1), 0.1 * w(t, 0.5, 0))
        case .listening:
            let beat = st.truncatingRemainder(dividingBy: 2.6) / 2.6
            let hum = beat < 0.28 ? sin(beat / 0.28 * Double.pi) : 0
            open.to = 0; smile.to = 0.85; round.to = 0; cat.to = 0; eyeSize.to = 1.05; lean.to = 0.8
            tilt.to = -0.13; ear.to = 1; spinSpeed.to = 0.006; blush.to = 0.65
            browUp.to = 0.35 + 0.25 * hum; nod.to = 0.06 * hum
            if hum > 0.9, t > blinkUntil + 0.5 { blinkUntil = t + 0.12 }
            return (0.05, 0.12)
        case .preparing:
            open.to = 0.3; smile.to = 0.9; cat.to = 0; wide.to = 1.05; blush.to = 0.7
            browUp.to = 0.45; lean.to = 0.5; bloom.to = 0.25 + 0.12 * w(t, 1.8, 0); spinSpeed.to = 0.12
            return (0.2 * w(t, 0.9, 0), 0.6)
        case .thinking:
            open.to = 0.1; round.to = 0.75; wide.to = 0.66; side.to = 0.9; cat.to = 0
            tilt.to = 0.2 + 0.05 * w(t, 1.1, 0); browA.to = 1; browSkew.to = 1; spinSpeed.to = 0.55; smile.to = 0.15
            return (-0.75 + 0.35 * w(t, 0.9, 0), 0.85)
        case .working:
            let face = errand.face
            open.to = face.open; smile.to = face.smile; wide.to = face.wide; round.to = face.round; tongue.to = face.tongue
            arc.to = face.arc; blush.to = face.blush; browUp.to = face.browUp; eyeSize.to = face.eyeSize; bloom.to = face.bloom
            tilt.to = face.tilt; nod.to = face.nod; spinSpeed.to = 0.02
            return face.look
        case .answering:
            cat.to = 0; nod.to = 0.02 * w(t, 4.2, 0); smile.to = 0.7; blush.to = 0.6
            if t > nextViseme {
                viseme = random.pick(Self.visemes)
                nextViseme = t + 0.085 + random.next() * 0.11
                if random.next() < 0.08 {
                    viseme = [0, 1.05, 0, 0]
                    nextViseme += 0.3
                }
            }
            open.to = viseme[0]; wide.to = viseme[1]; round.to = viseme[2]; tongue.to = viseme[3]
            return (0.25 * w(t, 0.8, 0), -0.42)
        case .waiting:
            tilt.to = -0.26; open.to = 0.16; round.to = 0.8; wide.to = 0.72; cat.to = 0; eyeSize.to = 1.12
            browA.to = 1; browUp.to = 0.9; browSkew.to = -0.6; lean.to = 0.6
            return (0, 0)
        case .finished:
            open.to = 0.72; smile.to = 1; tongue.to = 0.75; wide.to = 1.18; cat.to = 0; arc.to = 1; blush.to = 1
            bloom.to = 0.3; glow.to = 1; spinSpeed.to = 0.1
            return (0, 0)
        case .failed:
            smile.to = -0.9; open.to = 0; wide.to = 0.8; cat.to = 0
            droop.to = 1; browA.to = 1; browTilt.to = 1; blush.to = 0.2; tilt.to = 0.12; eyeSize.to = 0.94
            return (0.2 * w(t, 0.6, 0), -0.65)
        case .offline:
            let breath = 0.5 + 0.5 * w(t, 1.25, 0)
            arcDown.to = 1; open.to = 0.08 + 0.18 * breath; round.to = 1; wide.to = 0.62; cat.to = 0; smile.to = 0.2
            tilt.to = 0.24; droop.to = 0.45 + 0.1 * breath; blush.to = 0.65; spinSpeed.to = 0.015; fold.to = 1
            return (0, 0)
        }
    }

    static let visemes: [[Double]] = [
        [0.9, 1.05, 0, 0.4], [0.5, 1.22, 0, 0.1], [0.68, 0.74, 0.85, 0.25], [0, 0.95, 0, 0], [0.34, 0.66, 1, 0.1], [0.75, 1.1, 0.2, 0.55],
    ]

    private func browRaise(_ sign: Double, time t: Double) -> Double {
        let talk = mood == .answering ? max(0, open.x) * 0.045 : 0
        let blinkDip = (1 - min(1, lid.x)) * 0.02
        let own = 0.012 * Self.wave(t, 0.8, sign * 1.7)
        return (browUp.x + browSkew.x * sign * 0.7) * 0.075 + (eyeSize.x - 1) * 0.25 + talk - blinkDip + browLift.x * 0.05 + own + lookY.x * 0.02
    }

    private func light(time t: Double, moodTime st: Double) -> AvatarLight {
        let w = Self.wave
        let hv = halo.x
        var pulse = 0.55 + 0.1 * w(t, 1.3, 0)
        switch mood {
        case .answering: pulse = 0.45 + 0.35 * max(0, open.x)
        case .waiting: pulse = 0.4 + 0.3 * (0.5 + 0.5 * sin(t * 2.2))
        case .preparing: pulse = 0.35 + 0.3 * min(1, st / 1.5) + 0.08 * w(t, 1.8, 0)
        case .offline: pulse = 0.35 + 0.15 * (0.5 + 0.5 * w(t, 1.25, 0))
        case .failed: pulse = 0.4
        default: break
        }
        let ripples = (0 ..< Self.rippleCount).map { i -> AvatarRipple in
            let p = (t * 0.45 + Double(i) / Double(Self.rippleCount)).truncatingRemainder(dividingBy: 1)
            let shown = mood == .listening ? hv : 0
            return AvatarRipple(scale: 0.95 + p * 0.95, opacity: shown * min(1, p * 4) * (1 - p) * 0.9)
        }
        let motes = (0 ..< Self.moteCount).map { i -> AvatarMote in
            let d = Double(i)
            var mote = AvatarMote(x: 0, y: 0, size: 0)
            switch mood {
            case .thinking where i < 3:
                let a = t * 0.7 + d * 2.1
                mote = AvatarMote(x: cos(a) * 1.75, y: 0.25 + sin(a) * 1.55, size: 0.32 + 0.06 * sin(t * 3 + d))
            case .preparing:
                let p = (t * 0.5 + d / 6).truncatingRemainder(dividingBy: 1)
                let a = d * 1.05 + 0.4
                let r = 2.3 - p
                mote = AvatarMote(x: cos(a) * r, y: sin(a) * r, size: 0.3 * min(1, p * 4) * (1 - p) * 1.6)
            case .answering where i < 4:
                let p = (t * 0.6 + d / 4).truncatingRemainder(dividingBy: 1)
                mote = AvatarMote(x: 1.5 + 0.25 * sin(p * 6 + d), y: 0.4 + p * 1.5, size: 0.26 * min(1, p * 4) * (1 - p) * 1.5)
            default:
                break
            }
            mote.size *= hv * 1.5
            return mote
        }
        let sun = glow.x
        let sunMotes = Self.sunMoteSeeds.map { seed -> AvatarMote in
            let p = (t * 0.32 + seed.delay).truncatingRemainder(dividingBy: 1)
            let size = seed.size * sun * min(1, p * 5) * min(1, (1 - p) * 4) * (0.8 + 0.2 * sin(t * 6 + seed.delay * 20))
            return AvatarMote(x: seed.x + 0.12 * sin(t * 1.3 + seed.delay * 9), y: 2.1 - p * 4.2, size: size)
        }
        return AvatarLight(
            halo: min(1, hv * pulse * 1.5 * (1 - errand.dim)),
            haloScale: 0.9 + 0.08 * pulse,
            ripples: ripples,
            motes: motes,
            sun: sun,
            sunTurn: t * 0.12,
            sunScale: 0.85 + 0.15 * sun + 0.03 * w(t, 1.4, 0),
            sunMotes: sunMotes
        )
    }

    private func pose(moodTime st: Double) -> AvatarPose {
        let t = clock
        let w = Self.wave
        let sleeping = mood == .offline
        let breathe = 0.5 + 0.5 * w(t, sleeping ? 1.25 : 1.6, 0)
        let sq = squash.x * 0.08
        let count = Double(Self.petalCount)
        let petals = (0 ..< Self.petalCount).map { i -> AvatarPetal in
            let phase = Double(i) * 0.45
            var s = Self.petalLength(i) + 0.025 * w(t, 1.6, phase)
            var bend = Self.petalBase(i) + 0.04 * w(t, 1.6, phase)
            switch mood {
            case .answering:
                s += 0.025 * max(0, sin(t * 4.5 - Double(i) * 0.6))
            case .waiting where i == 3:
                bend += 0.4
                s += 0.1 + 0.08 * sin(t * 9)
            default:
                break
            }
            s += bloom.x * 0.12 - fold.x * 0.3
            bend += fold.x * 1.15
            bend -= droop.x * 0.6 + bloom.x * 0.2
            let around = Double(i) / count * Double.pi * 2 + spin
            bend += 0.012 * hop.v + 0.08 * tilt.v * sin(around)
            let toward = pow(max(0, cos(around + Double.pi / 2 - 0.35)), 3)
            bend += ear.x * toward * (0.55 + 0.06 * w(t, 5, Double(i)))
            s += ear.x * toward * 0.06
            let moved = errand.petal(toward: Self.petalAngle(i) + spin + Double.pi / 2)
            s += moved.scale
            bend += moved.tilt
            return AvatarPetal(scale: s * (1 - droop.x * 0.1), tilt: bend)
        }
        let backs = (0 ..< Self.petalCount).map { i in
            AvatarPetal(
                scale: 1 + bloom.x * 0.1 - fold.x * 0.25,
                tilt: -0.36 - droop.x * 0.55 + 0.03 * w(t, 1.6, Double(i) * 0.45 + 1) + 0.015 * hop.v + fold.x
            )
        }
        let eyeVisible = 1 - max(arc.x, arcDown.x)
        let openness = max(0.04, lid.x) * max(0, min(1, eyeVisible * 1.6 - 0.3))
        let grin = max(0, smile.x)
        let laugh = max(arc.x, 0)
        return AvatarPose(
            mood: mood,
            time: t,
            moodTime: st,
            face: AvatarFeatures(
                open: open.x, wide: wide.x, smile: smile.x, round: round.x, tongue: tongue.x, cat: cat.x, side: side.x, poke: poke.x,
                browA: browA.x, browUp: browUp.x, browTilt: browTilt.x,
                browLeft: browRaise(-1, time: t), browRight: browRaise(1, time: t), browShift: lookX.x * 0.03,
                blush: blush.x, arc: arc.x, arcDown: arcDown.x
            ),
            rootY: hop.x * 0.22 - droop.x * 0.08 + (mood == .answering ? 0.015 * w(t, 4.2, 0) : 0),
            rootRotation: (rotX.x, rotY.x),
            bodyScale: (1 + sq + 0.008 * breathe, 1 - sq + 0.012 * breathe),
            bodyRotation: (nod.x * 2 + droop.x * 0.18 - lean.x * 0.1 + errand.bow, (mood == .idle ? 0.05 * w(t, 1.05, 0) : 0) + tilt.x * 0.6),
            frontSpin: spin,
            backSpin: -spin * 0.6,
            petals: petals,
            backPetals: backs,
            headRotation: (-lookY.x * 0.08 + droop.x * 0.1 + errand.headTurn.x, lookX.x * 0.12 + errand.headTurn.y, tilt.x * 0.4),
            headZ: 0.36 + lean.x * 0.08,
            look: (lookX.x, lookY.x),
            eyeSize: eyeSize.x,
            eyeOpenness: openness,
            nose: (
                x: side.x * 0.03 + lookX.x * 0.035,
                y: -0.15 + 0.02 * grin + 0.045 * laugh + 0.02 * browUp.x - 0.025 * droop.x + lookY.x * 0.025 - 0.02 * max(0, open.x - 0.5),
                width: 1 + 0.1 * grin + 0.22 * laugh - 0.08 * round.x,
                height: 1 - 0.2 * laugh + 0.12 * round.x + 0.08 * droop.x
            ),
            light: light(time: t, moodTime: st),
            symbolY: 1.06 + 0.03 * w(t, 1.6, 0),
            bodyLift: errand.lift,
            bodyShrink: errand.shrink,
            errand: errand.pose
        )
    }
}
