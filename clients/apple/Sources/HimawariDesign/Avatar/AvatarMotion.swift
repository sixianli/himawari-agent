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
    case stopped
    case offline

    var showsSymbol: Bool { self != .idle && self != .working }
}

struct AvatarSpring: Sendable {
    private static let barelyBends = 1e-6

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
        let half = d / 2
        let bend = half * half - k
        let speed = abs(bend).squareRoot()
        let turn = speed * dt
        let along = bend < 0 ? cos(turn) : cosh(turn)
        let across = turn < Self.barelyBends ? dt : (bend < 0 ? sin(turn) : sinh(turn)) / speed
        let fade = exp(-half * dt)
        let away = x - to
        x = to + fade * (away * along + (v + half * away) * across)
        v = fade * (v * along - (half * v + k * away) * across)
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
    public var side: Double
    public var poke: Double
    public var browA: Double
    public var browUp: Double
    public var browTilt: Double
    public var browLeft: Double
    public var browRight: Double
    public var browShift: Double
    public var blush: Double
    public var shutLeft: Double
    public var shutRight: Double
    public var sleeps: Bool

    static let browSteps = 4.0

    public func snapped(steps: Double) -> AvatarFeatures {
        let snap: (Double) -> Double = { ($0 * steps).rounded() / steps }
        let fine: (Double) -> Double = { ($0 * steps * Self.browSteps).rounded() / (steps * Self.browSteps) }
        return AvatarFeatures(
            open: snap(open), wide: snap(wide), smile: snap(smile), round: snap(round), tongue: snap(tongue),
            side: snap(side), poke: snap(poke), browA: snap(browA), browUp: snap(browUp), browTilt: snap(browTilt),
            browLeft: fine(browLeft), browRight: fine(browRight), browShift: fine(browShift),
            blush: snap(blush), shutLeft: snap(shutLeft), shutRight: snap(shutRight), sleeps: sleeps && max(shutLeft, shutRight) * steps >= 0.5
        )
    }
}

public struct AvatarEyePose: Sendable, Equatable {
    public var upper: Double
    public var lower: Double
    public var slant: Double
    public var gaze: SIMD2<Double>
    public var shut: Double
    public var isHidden: Bool

    var squeeze: Double { AvatarMotion.ease((0.75 - (upper - lower)) / 0.7) }
}

public struct AvatarPetal: Sendable, Equatable {
    public var scale: Double
    public var tilt: Double
    public var swing: Double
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
    public var cheer: Double
    public var purse: Double
    public var eyes: [AvatarEyePose]
    public var eyeSize: Double
    public var rootY: Double
    public var rootRotation: (x: Double, y: Double)
    public var bodyPosition: (x: Double, y: Double)
    public var bodyScale: (x: Double, y: Double)
    public var bodyRotation: (x: Double, y: Double, z: Double)
    public var frontSpin: Double
    public var backSpin: Double
    public var petals: [AvatarPetal]
    public var backPetals: [AvatarPetal]
    public var headRotation: (x: Double, y: Double, z: Double)
    public var headZ: Double
    public var look: (x: Double, y: Double)
    public var light: AvatarLight
    public var symbolY: Double
    var stem: (x: Double, y: Double)
    var arms: [AvatarArmPose]
    var bodyShrink: Double
    var stage: Double
    var rise: Double
    var errand: AvatarErrandPose?
}

public enum AvatarTreat: String, CaseIterable, Sendable {
    case cheeks, wink, hello, peek, dance, giggle, curious

    static let round: [AvatarTreat] = [.cheeks, .wink, .hello, .peek, .dance, .giggle, .curious, .cheeks, .wink, .peek]

    var seconds: Double {
        switch self {
        case .cheeks, .curious: 2.4
        case .wink: 1.1
        case .hello: 2
        case .peek: 1.9
        case .dance: 2.6
        case .giggle: 1.5
        }
    }
}

public final class AvatarMotion {
    public static let petalCount = AvatarFlower.rays.count
    public static let framesPerSecond = 30
    static let settledFor = 2.0
    static let sunMoteSeeds: [(x: Double, size: Double, delay: Double)] = [
        (1.5, 0.42, 0), (-1.55, 0.36, 0.17), (1.05, 0.3, 0.34), (-0.95, 0.36, 0.5), (1.75, 0.28, 0.66), (-1.8, 0.3, 0.82), (0.45, 0.24, 0.25), (-0.4, 0.26, 0.6),
    ]
    static let moteCount = 6
    static let rippleCount = 3

    static func jitter(_ k: Double) -> Double { sin(k * 78.233) * 0.5 }
    static func petalAngle(_ i: Int) -> Double { AvatarFlower.rays[i].angle }
    static func petalBase(_ i: Int) -> Double { 0.02 + jitter(Double(i + 3)) * 0.1 }
    static func petalTwist(_ i: Int) -> Double { 0.3 + jitter(Double(i + 7)) * 0.24 }
    static func backTwist(_ i: Int) -> Double { jitter(Double(i + 13)) * 0.3 }

    public private(set) var mood: AvatarMood
    private var errand = AvatarErrand()
    private var random: AvatarRandom
    private var clock = 0.0
    private var moodAt = 0.0
    private var spin = 0.0
    private var blinkAt = 1.5
    private var blinkUntil = 0.0
    private var treat: AvatarTreat?
    private var treatsGiven = 0
    private var treatAt = 0.0
    private var nextTreat = 1.6
    private var glance = (x: 0.0, y: 0.0, until: 0.0)
    private var nextViseme = 0.0
    private var viseme: [Double] = [0, 1, 0, 0]
    private var arms = [AvatarArm(side: -1), AvatarArm(side: 1)]

    private var open = AvatarSpring.calm(0, 260, ratio: 0.8)
    private var wide = AvatarSpring.calm(1, 200)
    private var smile = AvatarSpring.calm(0.6, 160)
    private var round = AvatarSpring.calm(0, 220)
    private var tongue = AvatarSpring.calm(0, 140)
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
    private var wink = AvatarSpring.calm(0, 420)
    private var lookX = AvatarSpring.calm(0, 340)
    private var lookY = AvatarSpring.calm(0, 340)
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
    private var swayX = AvatarSpring.calm(0, 30, ratio: 0.62)
    private var swayY = AvatarSpring.calm(0, 60, ratio: 0.6)
    private var roll = AvatarSpring.calm(0, 34, ratio: 0.6)
    private var yaw = AvatarSpring.calm(0, 34, ratio: 0.75)
    private var pitch = AvatarSpring.calm(0, 38, ratio: 0.75)
    private var lagX = AvatarSpring.calm(0, 26, ratio: 0.42)
    private var lagRoll = AvatarSpring.calm(0, 24, ratio: 0.42)
    private var rotX = AvatarSpring.calm(0, 40)
    private var rotY = AvatarSpring.calm(0, 40)

    public init(mood: AvatarMood = .idle, seed: UInt64 = UInt64.random(in: 1 ... UInt64.max)) {
        self.mood = mood
        random = AvatarRandom(seed: seed)
    }

    public func take(_ step: AvatarStep) {
        errand.want(step)
    }

    public func set(_ next: AvatarMood) {
        guard next != mood else { return }
        mood = next
        moodAt = clock
        treat = nil
        nextTreat = clock + 1.6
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
        treat = nil
        glance = (0, 0, clock + 1)
        want(aim(clock, moodTime: Self.settledFor, still: true))
        lid.to = 1
        rotX.to = 0
        rotY.to = 0
        for path in Self.springs { self[keyPath: path].settle() }
        lagX.x = swayX.x
        lagRoll.x = turned
        hop.settle()
        squash.settle()
        for index in arms.indices {
            arms[index].aim(mood, treat: nil, grip: errand.grip, time: clock, moodTime: Self.settledFor, still: true)
            arms[index].settle()
        }
        return pose(moodTime: Self.settledFor)
    }

    public func step(_ seconds: Double) -> AvatarPose {
        let dt = min(0.05, max(0, seconds))
        clock += dt
        let t = clock
        let st = t - moodAt
        errand.advance(dt, working: mood == .working)
        offerTreat(at: t)
        want(aim(t, moodTime: st, still: false))
        if mood != .offline, mood != .finished, t > blinkAt {
            blink()
            browLift.v += 1.2
            if random.next() < 0.4 { swayY.v -= 0.12 }
        }
        lid.to = t < blinkUntil ? 0.06 : 1
        rotY.to = 0.12 * Self.wave(t, 0.4)
        rotX.to = 0.05 * Self.wave(t, 0.3)
        lagX.to = swayX.x
        lagRoll.to = turned
        for path in Self.springs { self[keyPath: path].step(dt) }
        lagX.step(dt)
        lagRoll.step(dt)
        hop.step(dt)
        squash.step(dt)
        if hop.x < 0 {
            hop.x = 0
            if hop.v < -1 { squash.v -= hop.v * 0.5 }
            hop.v = 0
        }
        spin += spinSpeed.x * dt
        for index in arms.indices {
            arms[index].aim(mood, treat: treat, grip: errand.grip, time: errand.grip == .tap ? errand.clock : t, moodTime: st, still: false)
            arms[index].step(dt)
        }
        return pose(moodTime: st)
    }

    private var turned: Double { roll.x + tilt.x * 0.6 }

    private func offerTreat(at t: Double) {
        if let shown = treat, t > treatAt + shown.seconds { treat = nil }
        guard mood == .idle, treat == nil, t > nextTreat else { return }
        let next = AvatarTreat.round[treatsGiven % AvatarTreat.round.count]
        treat = next
        treatsGiven += 1
        treatAt = t
        nextTreat = t + next.seconds + 1.1 + random.next() * 1.3
        if next == .hello || next == .giggle { hop.v += 2.6 }
    }

    nonisolated(unsafe) private static let aims: [(KeyPath<AvatarAim, Double>, ReferenceWritableKeyPath<AvatarMotion, AvatarSpring>)] = [
        (\.open, \.open), (\.wide, \.wide), (\.smile, \.smile), (\.round, \.round), (\.tongue, \.tongue), (\.side, \.side), (\.poke, \.poke),
        (\.browA, \.browA), (\.browUp, \.browUp), (\.browTilt, \.browTilt), (\.browSkew, \.browSkew), (\.blush, \.blush), (\.arc, \.arc),
        (\.arcDown, \.arcDown), (\.wink, \.wink), (\.eyeSize, \.eyeSize), (\.tilt, \.tilt), (\.nod, \.nod), (\.ear, \.ear), (\.droop, \.droop),
        (\.fold, \.fold), (\.halo, \.halo), (\.spinSpeed, \.spinSpeed), (\.lean, \.lean), (\.bloom, \.bloom), (\.glow, \.glow),
        (\.swayX, \.swayX), (\.swayY, \.swayY), (\.roll, \.roll), (\.yaw, \.yaw), (\.pitch, \.pitch), (\.lookX, \.lookX), (\.lookY, \.lookY),
    ]

    nonisolated(unsafe) private static let springs = aims.map(\.1) + [\.browLift, \.lid, \.rotX, \.rotY]

    private func want(_ aim: AvatarAim) {
        for (wanted, spring) in Self.aims { self[keyPath: spring].to = aim[keyPath: wanted] }
    }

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

    private func aim(_ t: Double, moodTime st: Double, still: Bool) -> AvatarAim {
        var to = AvatarAim()
        let w: (Double, Double) -> Double = { still ? 0 : sin(t * $0 + $1) }
        let sway: (Double) -> Double = { w($0, 0) }
        switch mood {
        case .idle:
            rest(&to, at: t, w)
        case .listening:
            let beat = st.truncatingRemainder(dividingBy: 2.6) / 2.6
            let hum = beat < 0.28 ? sin(beat / 0.28 * Double.pi) : 0
            to.smile = 0.85
            to.eyeSize = 1.05
            to.lean = 0.8
            to.tilt = -0.13
            to.ear = 0.8
            to.spinSpeed = 0.006
            to.swayX = 0.14
            to.swayY = -0.05 * hum
            to.roll = -0.06 - 0.04 * hum
            to.yaw = 0.12
            to.blush = 0.65
            to.browUp = 0.35 + 0.25 * hum
            to.nod = 0.06 * hum
            to.lookX = 0.05
            to.lookY = 0.12
            if hum > 0.9, t > blinkUntil + 0.5 { blinkUntil = t + 0.12 }
        case .preparing:
            to.smile = 0.9
            to.wide = 0.9
            to.blush = 0.7
            to.browUp = 0.45
            to.lean = 0.5
            to.bloom = 0.25 + 0.12 * sway(1.8)
            to.spinSpeed = 0.12
            to.swayY = 0.07 * abs(sway(3))
            to.roll = 0.07 * sway(3)
            to.swayX = 0.07 * sway(3)
            to.lookX = 0.2 * sway(0.9)
            to.lookY = 0.6
        case .thinking:
            to.open = 0.1
            to.round = 0.75
            to.wide = 0.66
            to.side = 0.9
            to.tilt = 0.2 + 0.05 * sway(1.1)
            to.browA = 1
            to.browSkew = 1
            to.spinSpeed = 0.3
            to.smile = 0.15
            to.swayX = -0.12 + 0.06 * sway(1.1)
            to.yaw = -0.2 + 0.1 * sway(0.9)
            to.pitch = -0.1
            to.lookX = -0.75 + 0.35 * sway(0.9)
            to.lookY = 0.85
        case .working:
            errand.face(&to)
        case .answering:
            speak(at: t)
            to.open = viseme[0]
            to.wide = viseme[1]
            to.round = viseme[2]
            to.tongue = viseme[3]
            to.swayX = 0.12 * sway(1.9)
            to.roll = -0.09 * w(1.9, 0.5)
            to.yaw = 0.12 * sway(1.2)
            to.swayY = 0.03 * sway(3.8)
            to.browUp = 0.3 + 0.3 * sway(2.7)
            to.nod = 0.02 * sway(4.2)
            to.smile = 0.7
            to.blush = 0.6
            to.lookX = 0.25 * sway(0.8)
            to.lookY = -0.1
        case .waiting:
            to.tilt = -0.2
            to.open = 0.14
            to.round = 0.6
            to.wide = 0.8
            to.eyeSize = 1.12
            to.browA = 1
            to.browUp = 0.9
            to.browSkew = -0.3
            to.lean = 0.6
            to.swayX = 0.1 + 0.04 * sway(3.1)
            to.swayY = 0.03 * sway(3.1)
            to.blush = 0.85
        case .finished:
            to.open = 0.72
            to.tongue = 0.75
            to.wide = 1.18
            to.arc = 1
            to.blush = 1
            to.bloom = 0.3
            to.glow = 1
            to.spinSpeed = 0.3
            to.swayX = 0.2 * sin(st * 5.4)
            to.roll = -0.13 * sin(st * 5.4)
            to.swayY = 0.13 * abs(sin(st * 5.4 + 1.2))
        case .stopped:
            let nod = st < 1.7 ? max(0, sin(st * 7.4)) : 0
            to.smile = 0.75
            to.browUp = 0.35
            to.nod = 0.11 * nod
            to.arcDown = st > 0.15 && st < 1.1 ? 1 : 0
            to.swayY = -0.07 - 0.05 * nod
            to.roll = 0.09 + 0.03 * sway(1.2)
            to.spinSpeed = 0
            to.blush = 0.7
            to.swayX = 0.05 * sway(1.2)
        case .failed:
            to.smile = -0.9
            to.wide = 0.8
            to.droop = 1
            to.browA = 1
            to.browTilt = 1
            to.blush = 0.3
            to.tilt = 0.12
            to.swayX = 0.05 * sway(0.9)
            to.swayY = -0.08
            to.pitch = 0.12
            to.eyeSize = 0.94
            to.lookX = 0.2 * sway(0.6)
            to.lookY = -0.65
        case .offline:
            let breath = 0.5 + 0.5 * sway(1.25)
            to.arcDown = 1
            to.open = 0.08 + 0.18 * breath
            to.round = 1
            to.wide = 0.62
            to.smile = 0.2
            to.tilt = 0.24
            to.swayX = 0.12
            to.swayY = -0.06 + 0.05 * breath
            to.droop = 0.45 + 0.1 * breath
            to.blush = 0.65
            to.spinSpeed = 0.015
            to.fold = 1
        }
        if mood == .idle || mood == .finished { to.halo = 0 }
        return to
    }

    private func rest(_ to: inout AvatarAim, at t: Double, _ w: (Double, Double) -> Double) {
        let around = Double.pi * 2
        to.spinSpeed = max(-0.5, min(0.5, ((spin / around).rounded() * around - spin) * 0.9))
        to.tilt = 0.04 * w(0.7, 0)
        to.swayX = 0.12 * w(1.15, 0)
        to.swayY = 0.03 * w(2.3, 0)
        to.roll = 0.04 + 0.05 * w(1.15, -0.5)
        to.yaw = -0.22
        to.pitch = 0.03
        guard let treat else {
            if t > glance.until { glance = ((random.next() - 0.5) * 1.1, (random.next() - 0.4) * 0.5, t + 0.7 + random.next() * 1.2) }
            to.lookX = glance.x
            to.lookY = glance.y
            to.yaw += to.lookX * 0.2
            to.pitch -= to.lookY * 0.12
            return
        }
        let m = t - treatAt
        switch treat {
        case .cheeks:
            to.arc = 1
            to.blush = 1
            to.swayX = 0.1 * sin(m * 5)
            to.roll = 0.13 * sin(m * 5 - 0.4)
            to.smile = 1.2
        case .wink:
            to.wink = m > 0.12 && m < 0.75 ? 1 : 0
            to.roll = -0.2
            to.swayX = 0.14
            to.open = 0.34
            to.tongue = 0.6
            to.blush = 0.9
            to.lookY = 0.05
        case .hello:
            to.open = 0.5
            to.tongue = 0.7
            to.roll = 0.12 + 0.05 * sin(m * 6)
            to.swayX = -0.1
            to.blush = 0.8
            to.browUp = 0.5
        case .peek:
            let side: Double = treatsGiven.isMultiple(of: 2) ? 1 : -1
            to.lookX = side * 0.8
            to.lookY = -0.15
            to.swayX = side * 0.3
            to.roll = -side * 0.24
            to.yaw = side * 0.2
            to.open = 0.12
            to.round = 0.6
            to.browUp = 0.7
            to.eyeSize = 1.05
        case .dance:
            to.swayX = 0.26 * sin(m * 4.8)
            to.roll = -0.16 * sin(m * 4.8)
            to.swayY = 0.1 * abs(sin(m * 4.8 + 1.2))
            to.arc = 1
            to.open = 0.4
            to.tongue = 0.6
            to.spinSpeed = 0.5
            to.blush = 0.9
        case .giggle:
            to.arc = 1
            to.open = 0.55
            to.tongue = 0.7
            to.blush = 1
            to.swayY = 0.06 * sin(m * 9)
            to.pitch = 0.1
            to.roll = 0.08 * sin(m * 4.5)
        case .curious:
            let side: Double = m < 1.1 ? -1 : 1
            to.lookX = side * 0.8
            to.lookY = 0.75
            to.yaw = side * 0.34
            to.pitch = -0.16
            to.roll = -side * 0.12
            to.open = 0.18
            to.round = 0.75
            to.browUp = 0.8
            to.eyeSize = 1.08
        }
    }

    private func speak(at t: Double) {
        guard t > nextViseme else { return }
        viseme = random.pick(Self.visemes)
        nextViseme = t + 0.085 + random.next() * 0.11
        if random.next() < 0.08 {
            viseme = [0, 1.05, 0, 0]
            nextViseme += 0.3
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

    private func eye(_ sign: Double) -> AvatarEyePose {
        let joy = min(1, max(0, arc.x))
        let asleep = min(1, max(0, arcDown.x))
        let awakeLid = min(1.1, max(0, lid.x))
        let sad = max(0, browTilt.x)
        let awake = -0.45 + (1.6 + (eyeSize.x - 1) * 1.6 - 0.32 * sad) * awakeLid
        let laughing = max(joy, sign > 0 ? min(1, max(0, wink.x)) : 0)
        var upper = AvatarErrand.mix(awake, -0.62, asleep)
        var lower = -1.05 + 0.1 * cheer * (1 - asleep) + (1 - min(1, awakeLid)) * 0.42
        upper = AvatarErrand.mix(upper, 0.74, laughing)
        lower = AvatarErrand.mix(AvatarErrand.mix(lower, 0.7, laughing), -0.66, asleep)
        let gone = max(laughing, asleep)
        return AvatarEyePose(
            upper: upper, lower: min(lower, upper - 0.03), slant: -sign * (0.05 + 0.2 * sad),
            gaze: SIMD2(lookX.x * 0.2 - sign * 0.13, lookY.x * 0.17 - 0.19),
            shut: Self.ease((gone - 0.55) / 0.3), isHidden: gone >= 0.72
        )
    }

    private var cheer: Double { min(1, max(0, smile.x) * 0.45 + 0.55 * min(1, max(0, arc.x))) }

    private func pose(moodTime st: Double) -> AvatarPose {
        let t = clock
        let w = Self.wave
        let sleeping = mood == .offline
        let breathe = 0.5 + 0.5 * w(t, sleeping ? 1.25 : 1.6, 0)
        let sq = squash.x * 0.08
        let behind = lagRoll.x - turned
        let trailing = lagX.x - swayX.x
        let petals = (0 ..< Self.petalCount).map { i -> AvatarPetal in
            let phase = Double(i) * 0.45
            var s = 1 + 0.025 * w(t, 1.6, phase)
            var bend = Self.petalBase(i) + 0.04 * w(t, 1.6, phase)
            if mood == .answering { s += 0.025 * max(0, sin(t * 4.5 - Double(i) * 0.6)) }
            s += bloom.x * 0.12 - fold.x * 0.3
            bend += fold.x * 1.15 - droop.x * 0.6 - bloom.x * 0.2
            let around = Self.petalAngle(i) + spin
            bend += 0.012 * hop.v + 0.08 * tilt.v * sin(around) - abs(swayY.v) * 0.05
            let toward = pow(max(0, cos(around + Double.pi / 2 - 0.35)), 3)
            bend += ear.x * toward * (0.55 + 0.06 * w(t, 5, Double(i)))
            s += ear.x * toward * 0.06
            let moved = errand.petal(toward: around + Double.pi / 2)
            return AvatarPetal(scale: (s + moved.scale) * (1 - droop.x * 0.1), tilt: bend + moved.tilt, swing: behind * 0.75 - trailing * 0.5 * cos(around))
        }
        let backs = (0 ..< Self.petalCount).map { i in
            AvatarPetal(
                scale: 1 + bloom.x * 0.1 - fold.x * 0.25,
                tilt: -0.14 - droop.x * 0.55 + 0.03 * w(t, 1.6, Double(i) * 0.45 + 1) + 0.015 * hop.v + fold.x,
                swing: behind * 1.1
            )
        }
        let eyes = [eye(-1), eye(1)]
        return AvatarPose(
            mood: mood,
            time: t,
            moodTime: st,
            face: AvatarFeatures(
                open: open.x, wide: wide.x, smile: smile.x, round: round.x, tongue: tongue.x, side: side.x, poke: poke.x,
                browA: browA.x, browUp: browUp.x, browTilt: browTilt.x,
                browLeft: browRaise(-1, time: t), browRight: browRaise(1, time: t), browShift: lookX.x * 0.03,
                blush: blush.x, shutLeft: eyes[0].shut, shutRight: eyes[1].shut, sleeps: arcDown.x > max(arc.x, wink.x)
            ),
            cheer: cheer,
            purse: min(1, max(0, round.x)),
            eyes: eyes,
            eyeSize: 1 + (eyeSize.x - 1) * 0.7,
            rootY: hop.x * 0.22 - droop.x * 0.08 + (mood == .answering ? 0.015 * w(t, 4.2, 0) : 0),
            rootRotation: (rotX.x, rotY.x),
            bodyPosition: (swayX.x, errand.lift + swayY.x),
            bodyScale: (1 + sq + 0.008 * breathe, 1 - sq + 0.012 * breathe),
            bodyRotation: (nod.x * 2 + droop.x * 0.18 - lean.x * 0.1 + errand.bow + pitch.x, yaw.x, turned),
            frontSpin: spin,
            backSpin: -spin * 0.6,
            petals: petals,
            backPetals: backs,
            headRotation: (-lookY.x * 0.08 + droop.x * 0.1 + errand.headTurn.x, lookX.x * 0.12 + errand.headTurn.y, tilt.x * 0.4),
            headZ: 0.36 + lean.x * 0.08,
            look: (lookX.x, lookY.x),
            light: light(time: t, moodTime: st),
            symbolY: 1 + 0.03 * w(t, 1.6, 0),
            stem: (swayX.x, swayY.x + errand.lift),
            arms: arms.map { $0.pose(leanX: swayX.x, leanY: swayY.x + errand.lift) },
            bodyShrink: errand.shrink,
            stage: errand.stage,
            rise: errand.rise,
            errand: errand.pose
        )
    }
}
