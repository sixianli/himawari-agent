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

    var showsSymbol: Bool { self != .idle && self != .finished }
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
    public var browSkew: Double
    public var blush: Double
    public var arc: Double
    public var arcDown: Double

    public func snapped(steps: Double) -> AvatarFeatures {
        let snap: (Double) -> Double = { ($0 * steps).rounded() / steps }
        return AvatarFeatures(
            open: snap(open), wide: snap(wide), smile: snap(smile), round: snap(round), tongue: snap(tongue),
            cat: snap(cat), side: snap(side), poke: snap(poke), browA: snap(browA), browUp: snap(browUp),
            browTilt: snap(browTilt), browSkew: snap(browSkew), blush: snap(blush), arc: snap(arc), arcDown: snap(arcDown)
        )
    }
}

public struct AvatarPetal: Sendable, Equatable {
    public var scale: Double
    public var tilt: Double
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
    public var symbolY: Double
    public var stars: [Double]
}

public final class AvatarMotion {
    public static let petalCount = 14
    public static let framesPerSecond = 30
    static let starSizes: [(size: Double, delay: Double)] = [(0.5, 0), (0.36, 0.3), (0.3, 0.55), (0.26, 0.8)]

    public private(set) var mood: AvatarMood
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

    private var open = AvatarSpring(0, 260, 18)
    private var wide = AvatarSpring(1, 200, 16)
    private var smile = AvatarSpring(0.6, 160, 14)
    private var round = AvatarSpring(0, 220, 18)
    private var tongue = AvatarSpring(0, 140, 14)
    private var cat = AvatarSpring(0, 120, 14)
    private var side = AvatarSpring(0, 90, 12)
    private var poke = AvatarSpring(0, 120, 12)
    private var browA = AvatarSpring(0, 90, 14)
    private var browUp = AvatarSpring(0, 120, 12)
    private var browTilt = AvatarSpring(0, 120, 12)
    private var browSkew = AvatarSpring(0, 90, 12)
    private var blush = AvatarSpring(0.55, 60, 12)
    private var arc = AvatarSpring(0, 140, 18)
    private var arcDown = AvatarSpring(0, 140, 18)
    private var lookX = AvatarSpring(0, 160, 16)
    private var lookY = AvatarSpring(0, 160, 16)
    private var lid = AvatarSpring(1, 300, 26)
    private var eyeSize = AvatarSpring(1, 160, 12)
    private var hop = AvatarSpring(0, 220, 14)
    private var squash = AvatarSpring(0, 260, 12)
    private var tilt = AvatarSpring(0, 70, 10)
    private var nod = AvatarSpring(0, 90, 11)
    private var droop = AvatarSpring(0, 60, 10)
    private var spinSpeed = AvatarSpring(0.05, 20, 8)
    private var lean = AvatarSpring(0, 80, 11)
    private var bloom = AvatarSpring(0, 120, 9)
    private var rotX = AvatarSpring(0, 40, 9)
    private var rotY = AvatarSpring(0, 40, 9)

    public init(mood: AvatarMood = .idle, seed: UInt64 = UInt64.random(in: 1 ... UInt64.max)) {
        self.mood = mood
        random = AvatarRandom(seed: seed)
    }

    public func set(_ next: AvatarMood) {
        guard next != mood else { return }
        mood = next
        moodAt = clock
        micro = nil
        switch next {
        case .finished:
            hop.v = 9
            bloom.v = 6
            squash.v = -3
        case .preparing:
            hop.v = 4
        case .failed:
            droop.v = 2
        default:
            break
        }
    }

    public func settled() -> AvatarPose {
        let follow = aim(clock)
        lookX.to = follow.x
        lookY.to = follow.y
        lid.to = mood == .working ? 0.78 : 1
        for path in Self.springs { self[keyPath: path].settle() }
        hop.settle()
        squash.settle()
        return pose(moodTime: 1)
    }

    public func step(_ seconds: Double) -> AvatarPose {
        let dt = min(0.05, max(0, seconds))
        clock += dt
        let t = clock
        if mood == .idle, t > nextMicro {
            micro = random.pick(["grin", "hum", "tilt", "look", "wiggle"])
            microUntil = t + 0.9 + random.next() * 0.8
            nextMicro = t + 3 + random.next() * 3
            if micro == "grin" || micro == "tilt" { hop.v = 2.5 }
        }
        if micro != nil, t > microUntil { micro = nil }
        let target = aim(t)
        lookX.to = target.x
        lookY.to = target.y
        if mood != .offline, mood != .finished, t > blinkAt { blink() }
        lid.to = t < blinkUntil ? 0.06 : (mood == .working ? 0.78 : 1)
        rotY.to = 0.12 * Self.wave(t, 0.4)
        rotX.to = 0.05 * Self.wave(t, 0.3)
        let st = t - moodAt
        if mood == .preparing, sin(t * 6.2) > 0.96, hop.x < 0.05 { hop.v = 5 }
        if mood == .finished, st > 0.9, st < 3, sin(t * 5) > 0.97, hop.x < 0.05 { hop.v = 5 }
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
        \.open, \.wide, \.smile, \.round, \.tongue, \.cat, \.side, \.poke, \.browA, \.browUp, \.browTilt, \.browSkew,
        \.blush, \.arc, \.arcDown, \.lookX, \.lookY, \.lid, \.eyeSize, \.tilt, \.nod, \.droop, \.spinSpeed, \.lean, \.bloom,
        \.rotX, \.rotY,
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

    private func aim(_ t: Double) -> (x: Double, y: Double) {
        open.to = 0
        wide.to = 1
        smile.to = 0.65
        round.to = 0
        tongue.to = 0
        cat.to = 1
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
            case "wiggle"?:
                side.to = 0.9 * (sin(t * 3) >= 0 ? 1 : -1); smile.to = 0.75; cat.to = 0
            default:
                break
            }
            return (0.25 * w(t, 0.37, 0) + 0.15 * (w(t, 0.9, 0) >= 0 ? 1 : -1), 0.1 * w(t, 0.5, 0))
        case .listening:
            open.to = 0.18 + 0.06 * w(t, 3, 0); smile.to = 0.75; round.to = 0.25; cat.to = 0; eyeSize.to = 1.16; lean.to = 1
            browA.to = 0.7; browUp.to = 0.55; nod.to = 0.05 * max(0, w(t, 2.6, 0))
            return (0.2 * w(t, 0.45, 0), 0.15)
        case .preparing:
            open.to = 0.32; smile.to = 0.9; cat.to = 0; wide.to = 1.08; blush.to = 0.7; browA.to = 0.5; browUp.to = 0.5
            return (0, 0.75)
        case .thinking:
            open.to = 0.1; round.to = 0.75; wide.to = 0.66; side.to = 0.9; cat.to = 0
            tilt.to = 0.2 + 0.05 * w(t, 1.1, 0); browA.to = 1; browSkew.to = 1; spinSpeed.to = 0.55; smile.to = 0.15
            return (-0.75 + 0.35 * w(t, 0.9, 0), 0.85)
        case .working:
            smile.to = 0.35; wide.to = 0.85; poke.to = 0.75 + 0.25 * w(t, 5, 0); cat.to = 0
            nod.to = 0.07 * w(t, 5.6, 0); browA.to = 1; browTilt.to = -0.5; eyeSize.to = 0.9
            return (0.15 * w(t, 2.2, 0), -0.55)
        case .answering:
            cat.to = 0; nod.to = 0.035 * w(t, 8.5, 0); smile.to = 0.7; blush.to = 0.6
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
            return (0.2 * w(t, 0.45, 0), 0.2)
        case .finished:
            open.to = 0.72; smile.to = 1; tongue.to = 0.75; wide.to = 1.18; cat.to = 0; arc.to = 1; blush.to = 1; spinSpeed.to = 0.2
            return (0, 0)
        case .failed:
            smile.to = -0.9 + 0.08 * w(t, 17, 0); open.to = 0; wide.to = 0.8 + 0.03 * w(t, 13, 0); cat.to = 0
            droop.to = 1; browA.to = 1; browTilt.to = 1; blush.to = 0.2; tilt.to = 0.12; eyeSize.to = 0.94
            return (0.2 * w(t, 0.6, 0), -0.65)
        case .offline:
            let breath = 0.5 + 0.5 * w(t, 1.25, 0)
            arcDown.to = 1; open.to = 0.08 + 0.18 * breath; round.to = 1; wide.to = 0.62; cat.to = 0; smile.to = 0.2
            tilt.to = 0.24; droop.to = 0.45 + 0.1 * breath; blush.to = 0.65; spinSpeed.to = 0.015
            return (0, 0)
        }
    }

    static let visemes: [[Double]] = [
        [0.9, 1.05, 0, 0.4], [0.5, 1.22, 0, 0.1], [0.68, 0.74, 0.85, 0.25], [0, 0.95, 0, 0], [0.34, 0.66, 1, 0.1], [0.75, 1.1, 0.2, 0.55],
    ]

    private func pose(moodTime st: Double) -> AvatarPose {
        let t = clock
        let w = Self.wave
        let sleeping = mood == .offline
        let breathe = 0.5 + 0.5 * w(t, sleeping ? 1.25 : 1.6, 0)
        let sq = squash.x * 0.08
        let petals = (0 ..< Self.petalCount).map { i -> AvatarPetal in
            let phase = Double(i) * 0.45
            var s = 1 + 0.025 * w(t, 1.6, phase)
            var bend = -0.22 + 0.04 * w(t, 1.6, phase)
            switch mood {
            case .working:
                let wave = pow(max(0, sin(t * 5.7 - Double(i) * (Double.pi * 2 / Double(Self.petalCount)))), 3)
                s += 0.12 * wave
                bend += 0.25 * wave
            case .answering:
                s += 0.04 * max(0, sin(t * 9 - Double(i) * 0.9))
            case .listening:
                bend += 0.18
            case .waiting where i == 2:
                bend += 0.4
                s += 0.1 + 0.08 * sin(t * 9)
            default:
                break
            }
            s += bloom.x * 0.12
            bend -= droop.x * 0.32 + bloom.x * 0.2
            return AvatarPetal(scale: s * (1 - droop.x * 0.1), tilt: bend)
        }
        let backs = (0 ..< Self.petalCount).map { i in
            AvatarPetal(scale: 1 + bloom.x * 0.1, tilt: -0.36 - droop.x * 0.3 + 0.03 * w(t, 1.6, Double(i) * 0.45 + 1))
        }
        let eyeVisible = 1 - max(arc.x, arcDown.x)
        let openness = max(0.04, lid.x) * max(0, min(1, eyeVisible * 1.6 - 0.3))
        let stars = Self.starSizes.map { star -> Double in
            guard mood == .finished else { return 0 }
            let twinkle = 0.5 + 0.5 * sin(t * 5 + star.delay * 9)
            return star.size * (0.55 + 0.6 * twinkle) * Self.ease(st * 3)
        }
        return AvatarPose(
            mood: mood,
            time: t,
            moodTime: st,
            face: AvatarFeatures(
                open: open.x, wide: wide.x, smile: smile.x, round: round.x, tongue: tongue.x, cat: cat.x, side: side.x, poke: poke.x,
                browA: browA.x, browUp: browUp.x, browTilt: browTilt.x, browSkew: browSkew.x, blush: blush.x, arc: arc.x, arcDown: arcDown.x
            ),
            rootY: hop.x * 0.22 - droop.x * 0.08 + (mood == .answering ? 0.03 * w(t, 8.5, 0) : 0),
            rootRotation: (rotX.x, rotY.x),
            bodyScale: (1 + sq + 0.008 * breathe, 1 - sq + 0.012 * breathe),
            bodyRotation: (nod.x * 2 + droop.x * 0.18 - lean.x * 0.1, (mood == .idle ? 0.05 * w(t, 1.05, 0) : 0) + tilt.x * 0.6),
            frontSpin: spin,
            backSpin: -spin * 0.6,
            petals: petals,
            backPetals: backs,
            headRotation: (-lookY.x * 0.08 + droop.x * 0.1, lookX.x * 0.12, tilt.x * 0.4),
            headZ: 0.36 + lean.x * 0.08,
            look: (lookX.x, lookY.x),
            eyeSize: eyeSize.x,
            eyeOpenness: openness,
            symbolY: 1.28 + 0.04 * w(t, 2, 0),
            stars: stars
        )
    }
}
