import Foundation

public enum AvatarCargo: String, CaseIterable, Sendable {
    case pollen
    case web
    case mail
    case file

    var hang: Double {
        switch self {
        case .pollen: 0.33
        case .web: 0.36
        case .mail: 0.27
        case .file: 0.38
        }
    }

    var string: Double {
        switch self {
        case .pollen: 0.1
        case .web: 0.13
        case .mail, .file: 0
        }
    }

    var size: Double { self == .web ? 0.96 : 1 }
    var bounces: Bool { self == .web }
    var tickles: Bool { self == .pollen }
}

typealias AvatarPoint = SIMD3<Double>

struct AvatarFlightPath: Sendable {
    private struct Leg {
        let start: Double
        let length: Double
        let c0: AvatarPoint
        let c1: AvatarPoint
        let c2: AvatarPoint
        let c3: AvatarPoint
    }

    private let legs: [Leg]

    init(_ stops: [(at: Double, point: AvatarPoint)]) {
        let points: [AvatarPoint] = stops.map(\.point)
        let last = points.count - 1
        var legs: [Leg] = []
        for index in 0 ..< last {
            let from = points[index]
            let to = points[index + 1]
            let before: AvatarPoint = index > 0 ? points[index - 1] : from + from - to
            let after: AvatarPoint = index + 2 <= last ? points[index + 2] : to + to - from
            let middle = Self.gap(from, to) ?? 1
            let first = Self.gap(before, from) ?? middle
            let final = Self.gap(to, after) ?? middle
            let straight: AvatarPoint = (to - from) / middle
            var leaving: AvatarPoint = (from - before) / first - (to - before) / (first + middle)
            leaving = (leaving + straight) * middle
            var arriving: AvatarPoint = (after - to) / final - (after - from) / (middle + final)
            arriving = (arriving + straight) * middle
            let across: AvatarPoint = to - from
            let c2: AvatarPoint = across * 3 - leaving * 2 - arriving
            let c3: AvatarPoint = leaving + arriving - across * 2
            legs.append(Leg(start: stops[index].at, length: stops[index + 1].at - stops[index].at, c0: from, c1: leaving, c2: c2, c3: c3))
        }
        self.legs = legs
    }

    private static func gap(_ a: AvatarPoint, _ b: AvatarPoint) -> Double? {
        let d = b - a
        let gap = (d * d).sum().squareRoot().squareRoot()
        return gap < 1e-4 ? nil : gap
    }

    func point(at time: Double) -> AvatarPoint {
        let leg = legs.last { $0.start <= time } ?? legs[0]
        let u = min(1, max(0, (time - leg.start) / leg.length))
        let curved: AvatarPoint = leg.c2 + leg.c3 * u
        let steered: AvatarPoint = leg.c1 + curved * u
        return leg.c0 + steered * u
    }
}

struct AvatarBeePose: Sendable, Equatable {
    var position: AvatarPoint
    var scale: Double
    var roll: Double
    var squish: AvatarPoint
    var yaw: Double
    var head: AvatarPoint
    var headRotation: AvatarPoint
    var buzz: Double
    var flap: Double
    var feelers: (left: Double, right: Double)
    var lid: Double
    var laughs: Bool
    var mouth: Double

    static func == (a: AvatarBeePose, b: AvatarBeePose) -> Bool {
        a.position == b.position && a.scale == b.scale && a.roll == b.roll && a.yaw == b.yaw && a.flap == b.flap
    }
}

struct AvatarGiftPose: Sendable, Equatable {
    var cargo: AvatarCargo
    var position: AvatarPoint
    var rotation: AvatarPoint
    var scale: AvatarPoint
    var opened: Double
    var time: Double
    var string: Double
}

struct AvatarErrandPose: Sendable, Equatable {
    var bee: AvatarBeePose
    var gift: AvatarGiftPose?
    var puff: Double?
}

struct AvatarErrandFace: Sendable {
    var open = 0.06
    var smile = 1.0
    var wide = 0.78
    var round = 0.0
    var tongue = 0.2
    var arc = 0.0
    var blush = 0.7
    var browUp = 0.3
    var eyeSize = 1.0
    var bloom = 0.0
    var tilt = 0.0
    var nod = 0.0
    var look = (x: 0.0, y: 0.0)
}

struct AvatarErrand: Sendable {
    static let trip = 7.4
    static let headStart = 0.1
    static let fullShrink = 0.15
    static let stillAt = 1.5
    static let longestTick = 0.012
    static let beeSize = 0.92
    static let giftGrowth = 1.12
    static let hold = AvatarPoint(1.26, 0, 1.5)
    static let seat = AvatarPoint(-1.18, 0.92, 1.2)
    static let rest = AvatarPoint(0.02, -1.2, 1.62)
    static let hidden = AvatarPoint(0.1, 0.1, -1.4)
    static let bite = AvatarPoint(0, -0.15, 0.46)
    static let hover = 1.35
    static let toss = 1.82
    static let land = 2.3
    static let sit = 3.2
    static let keep = 4.45
    static let gone = 4.95
    static let takeOff = 5.35
    static let path = AvatarFlightPath([
        (0, AvatarPoint(0.6, -0.5, -1.4)), (0.28, AvatarPoint(1.2, -0.7, -0.8)), (0.52, AvatarPoint(1.24, -0.55, 0.9)),
        (0.85, AvatarPoint(1.2, -0.32, 1.45)), (1.3, hold), (1.86, hold), (2.1, AvatarPoint(1.18, 0.75, 1.35)),
        (2.4, AvatarPoint(0.62, 1.14, 1.3)), (2.7, AvatarPoint(-0.2, 1.2, 1.35)), (2.95, AvatarPoint(-0.85, 1.1, 1.3)),
        (sit, seat), (takeOff, seat), (5.6, AvatarPoint(-1.12, 1.06, 1.1)), (5.95, AvatarPoint(-0.7, 1.2, 0.4)),
        (6.3, AvatarPoint(0.2, 1.2, -0.9)), (6.7, AvatarPoint(0.6, 0.4, -1.5)), (7.1, AvatarPoint(0.6, -0.5, -1.4)),
        (trip, AvatarPoint(0.6, -0.5, -1.4)),
    ])

    private(set) var amount = 0.0
    private(set) var cargo = AvatarCargo.pollen
    private var asked = AvatarCargo.pollen
    private var leaving = false
    private var clock = 0.0
    private var before = 0.0
    private var look = (x: 0.0, y: 0.0)
    private var shown = 1.0

    private var position = AvatarPoint(0.5, -0.4, -1.4)
    private var speed = AvatarPoint.zero
    private var yaw = 0.0
    private var beeLook = (x: 0.0, y: 0.0)
    private var roll = 0.0
    private var buzz = 1.0
    private var joy = 0.0
    private var gasp = 0.0
    private var perched = false
    private var blinkAt = 1.4
    private var squash = AvatarSpring(0, 260, 13)
    private var swing = AvatarSpring(0, 60, 4.2)
    private var feel = AvatarSpring(0, 130, 7)
    private var seat = AvatarSpring(0, 150, 7)
    private var cup = AvatarSpring(0, 130, 8)
    private var jelly = AvatarSpring(0, 260, 9)

    private var giftPosition = AvatarPoint.zero
    private var giftRotation = AvatarPoint.zero
    private var giftSize = 0.0
    private var tossedFrom = AvatarPoint.zero

    var isOut: Bool { amount > 0 }
    var now: Double { (clock + Self.headStart).truncatingRemainder(dividingBy: Self.trip) }
    private var held: Bool { now < Self.toss }
    private var arrival: Double { Self.span(amount, 0.1, 0.5) }

    static func clamp(_ value: Double) -> Double { min(1, max(0, value)) }
    static func span(_ value: Double, _ from: Double, _ to: Double) -> Double { AvatarMotion.ease((value - from) / (to - from)) }
    static func mix(_ a: Double, _ b: Double, _ amount: Double) -> Double { a + (b - a) * amount }

    mutating func want(_ next: AvatarCargo) {
        asked = next
    }

    mutating func restart() {
        clock = 0
        before = 0
        cargo = asked
        shown = 1
        seat = AvatarSpring(0, 150, 7)
        cup = AvatarSpring(0, 130, 8)
        jelly = AvatarSpring(0, 260, 9)
    }

    private mutating func arrive() {
        restart()
        position = AvatarPoint(0.5, -0.4, -1.4)
        speed = .zero
        squash = AvatarSpring(0, 260, 13)
        swing = AvatarSpring(0, 60, 4.2)
    }

    mutating func advance(_ seconds: Double, working: Bool) {
        if working {
            if amount == 0 {
                arrive()
            } else if leaving, amount < 0.5 {
                restart()
            }
        }
        leaving = !working
        amount = working ? min(1, amount + seconds / 1.1) : max(0, amount - seconds / 0.75)
        guard amount > 0, seconds > 0 else { return }
        let ticks = Int((seconds / Self.longestTick).rounded(.up))
        for _ in 0 ..< ticks { tick(seconds / Double(ticks)) }
    }

    mutating func settle(working: Bool) {
        let next = asked
        self = AvatarErrand()
        asked = next
        guard working else { return }
        amount = 1
        arrive()
        let ticks = Int((Self.stillAt / Self.longestTick).rounded(.up))
        for _ in 0 ..< ticks { tick(Self.stillAt / Double(ticks)) }
        blinkAt = clock + 1
    }

    private mutating func tick(_ dt: Double) {
        clock += dt
        let c = now
        if c < before { cargo = asked }
        let passed: (Double) -> Bool = { [before] mark in before < mark && c >= mark && c < mark + 0.6 }
        if passed(Self.hover - 0.05) { squash.v -= 5 }
        if passed(Self.toss) {
            squash.v += 9
            speed.y += 1.6
        }
        if passed(Self.land) {
            cup.v += 9
            jelly.v -= 12
        }
        if passed(Self.sit) {
            seat.v += 7
            squash.v -= 10
        }
        if passed(Self.takeOff) {
            seat.v -= 9
            squash.v += 9
        }
        if passed(Self.keep) {
            cup.v -= 8
            jelly.v += 9
        }
        before = c
        seat.to = c >= Self.sit && c < Self.takeOff ? 1 : 0
        cup.to = c >= Self.land - 0.35 && c < Self.keep + 0.1 ? 1 : 0
        seat.step(dt)
        cup.step(dt)
        jelly.step(dt)
        shown = leaving ? min(shown, Self.clamp(amount * 2.4 - 0.9)) : min(1, shown + dt * 4)
        fly(at: c, dt)
        gaze(at: c, dt)
        carry(at: c)
    }

    private mutating func fly(at c: Double, _ dt: Double) {
        let seated = c >= Self.sit && c < Self.takeOff && !leaving
        let cheering = seated && c > Self.keep && c < 5.2
        let windUp = c > Self.toss - 0.34 && c < Self.toss ? sin((c - Self.toss + 0.34) / 0.34 * Double.pi) : 0
        var goal = Self.path.point(at: c)
        if held, c > 0.4 { goal.y += 0.075 * sin(clock * 6.4) - 0.03 }
        goal.x += 0.13 * windUp
        goal.y += 0.1 * windUp
        if seated { goal.y += (cheering ? 0.13 * abs(sin((c - Self.keep) * 8.4)) : 0) - 0.05 * seat.x }
        if leaving { goal = Self.hidden }
        perched = seated && !cheering
        if !perched {
            goal.y += 0.055 * sin(clock * 7.3) + 0.03 * sin(clock * 12.1)
            goal.x += 0.035 * sin(clock * 5.1 + 1)
        }
        let pull = leaving ? 60.0 : seated ? 170 : held ? 66 : 88
        let drag = leaving ? 12.0 : seated ? 17 : held ? 10.5 : 11.5
        speed += ((goal - position) * pull - speed * drag) * dt
        position += speed * dt
        let crouching = c > 5.12 && c < Self.takeOff
        squash.to = crouching ? -1 : 0
        swing.to = max(-0.9, min(0.9, -speed.x * 0.16))
        feel.to = max(-0.8, min(0.8, -speed.x * 0.14))
        squash.step(dt)
        swing.step(dt)
        feel.step(dt)

        let ease: (Double) -> Double = { 1 - exp(-dt * $0) }
        let facing: Double = if c > 0.75, c < 2 {
            -1
        } else if seated {
            1
        } else if abs(speed.x) > 0.35 {
            speed.x > 0 ? 1 : -1
        } else {
            yaw > -Double.pi / 2 ? 1 : -1
        }
        yaw += ((facing > 0 ? 0 : -Double.pi) - yaw) * ease(9)
        let glance = c > 0.6 && c < 2 ? -0.32 : seated ? 0.4 : facing * 0.5
        beeLook.x += (glance - beeLook.x) * ease(8)
        beeLook.y += ((held ? 0.1 : seated && c < Self.keep ? -0.8 : -0.1) - beeLook.y) * ease(8)
        let lean = perched ? 0 : max(-0.55, min(0.55, -speed.x * 0.1 + facing * speed.y * 0.07))
        roll += (lean - 0.2 * windUp - roll) * ease(12)
        buzz += ((perched && !crouching ? 0 : 1) - buzz) * ease(11)
        let glad = (c > Self.toss + 0.1 && c < 2.6) || (c > Self.keep && c < 5.3)
        joy += ((glad ? 1 : 0) - joy) * ease(14)
        gasp = c >= Self.toss && c < Self.toss + 0.3 ? 0.8 : 0
        if clock > blinkAt { blinkAt = clock + 1.8 + 1.3 * (0.5 + 0.5 * sin(clock * 9.7)) }
    }

    private mutating func gaze(at c: Double, _ dt: Double) {
        let toward: (Double) -> Double = { 1 - pow(1 - $0, dt * 30) }
        let watchesBee = !((c > Self.toss && c < 5.5) || c > 6.2 || c < 0.45)
        if watchesBee {
            let front = max(0.25, min(1, (position.z + 1.2) / 1.6))
            stare(x: max(-1, min(1, position.x * 0.62)) * front, y: max(-1, min(1, position.y * 0.62)) * front, toward(0.2))
        } else if c >= Self.toss, c < Self.land {
            stare(x: giftPosition.x * 0.8, y: giftPosition.y * 0.75, toward(0.3))
        } else if studying(at: c) {
            stare(x: cargo.bounces ? 0 : 0.42 * sin((c - Self.land) * 5.2), y: -1, toward(0.2))
        } else if seeking(at: c) {
            stare(x: 0.6, y: -0.4, toward(0.08))
        }
    }

    private mutating func stare(x: Double, y: Double, _ amount: Double) {
        look.x += (x - look.x) * amount
        look.y += (y - look.y) * amount
    }

    private func studying(at c: Double) -> Bool { c >= Self.land && c < Self.keep - 0.5 }
    private func seeking(at c: Double) -> Bool { c >= 6.2 || c < 0.45 }

    private var mouth: AvatarPoint {
        let squish = squish
        let turned = Self.turn(Self.bite, by: headRotation) + headPosition
        let pressed = turned * squish * Self.beeSize * beeShown
        return position + Self.turn(pressed, by: AvatarPoint(0, 0, roll))
    }

    private var beeShown: Double { leaving ? Self.clamp(amount * 6) : 1 }

    private var squish: AvatarPoint {
        let rush = min(1, hypot(speed.x, speed.y) / 6)
        let press = squash.x * 0.2
        return AvatarPoint(1 - press * 0.8 + 0.13 * rush, 1 + press - 0.09 * rush, 1 - press * 0.4)
    }

    private var headPosition: AvatarPoint {
        AvatarPoint(0.25 * cos(yaw), 0.115 + 0.012 * sin(clock * 6), 0.17 - 0.2 * sin(yaw))
    }

    private var headRotation: AvatarPoint {
        AvatarPoint(-beeLook.y * 0.35, beeLook.x, 0.09 * sin(clock * 3.1) * (perched ? 1 : 0.4) - roll * 0.45)
    }

    static func turn(_ point: AvatarPoint, by angles: AvatarPoint) -> AvatarPoint {
        var p = point
        p = AvatarPoint(p.x * cos(angles.z) - p.y * sin(angles.z), p.x * sin(angles.z) + p.y * cos(angles.z), p.z)
        p = AvatarPoint(p.x * cos(angles.y) + p.z * sin(angles.y), p.y, -p.x * sin(angles.y) + p.z * cos(angles.y))
        return AvatarPoint(p.x, p.y * cos(angles.x) - p.z * sin(angles.x), p.y * sin(angles.x) + p.z * cos(angles.x))
    }

    private mutating func carry(at c: Double) {
        giftSize = cargo.size * Self.giftGrowth
        if c < Self.toss {
            let windUp = c > Self.toss - 0.34 ? sin((c - Self.toss + 0.34) / 0.34 * Double.pi) : 0
            let sway = swing.x * 0.9 - windUp * 0.35
            giftSize *= 0.86
            let drop = (cargo.hang + cargo.string - 0.01) * giftSize
            let mouth = mouth
            giftPosition = AvatarPoint(mouth.x + sin(sway) * drop, mouth.y - cos(sway) * drop, mouth.z + 0.08)
            giftRotation = AvatarPoint(0, 0, sway)
            tossedFrom = giftPosition
            giftSize *= Self.clamp((c - 0.05) * 6)
        } else if c < Self.land {
            let flown = (c - Self.toss) / (Self.land - Self.toss)
            giftPosition = tossedFrom + (Self.rest - tossedFrom) * flown
            giftPosition.y += 2.1 * flown * (1 - flown)
            giftSize *= Self.mix(0.86, 1, flown)
            giftRotation = AvatarPoint(0, 0, AvatarMotion.ease(flown) * Double.pi * 2)
        } else if c < Self.keep {
            giftPosition = Self.rest
            giftRotation = AvatarPoint(-0.08, 0, cargo.bounces ? 0 : 0.05 * sin(clock * 2.2))
            if cargo.bounces {
                let beat = (c - Self.land) * 1.55
                let height = beat < 1 ? 0.3 : beat < 2 ? 0.17 : 0
                let part = beat.truncatingRemainder(dividingBy: 1)
                giftPosition.y += height * 4 * part * (1 - part)
            }
            giftPosition.y -= 0.05 * cup.x
        } else {
            let kept = (c - Self.keep) / (Self.gone - Self.keep)
            let sunk = AvatarMotion.ease((kept - 0.25) / 0.75)
            giftPosition = AvatarPoint(
                Self.rest.x,
                Self.rest.y + 0.42 * sin(min(1, kept * 1.25) * Double.pi) - 0.02 * sunk,
                Self.mix(Self.rest.z, 0.55, sunk)
            )
            giftRotation = AvatarPoint(-0.08 - 0.5 * sunk, 0, 0)
            giftSize *= 1 - 0.78 * sunk
        }
    }

    var face: AvatarErrandFace {
        let c = now
        let watching = c > 0.45 && c < Self.toss
        let catching = c >= Self.toss && c < Self.land
        let studying = studying(at: c)
        let glad = c >= Self.keep - 0.5 && c < 5.5
        let seeking = seeking(at: c)
        let giggling = studying && cargo.tickles && c > Self.land + 0.1
        var face = AvatarErrandFace()
        face.open = glad ? 0.6 * (1 - Self.span(c, 4.9, 5.5)) : giggling ? 0.45 : catching ? 0.34 : watching ? 0.2 : 0.06
        face.smile = seeking ? 0.7 : 1
        face.wide = glad || giggling ? 1.05 : studying ? 0.62 : 0.78
        face.round = catching ? 0.5 : seeking ? 0.4 : 0
        face.tongue = glad ? 0.6 : 0.2
        face.arc = glad || giggling ? 1 : 0
        face.blush = glad || giggling ? 1 : 0.7
        face.browUp = catching ? 0.8 : watching ? 0.6 : studying ? 0.45 : 0.3
        face.eyeSize = catching || watching ? 1.1 : 1
        face.bloom = glad ? 0.7 : 0
        face.tilt = giggling ? 0.05 * sin(c * 19) : glad ? 0.07 * sin((c - Self.keep) * 8) : -look.x * 0.07
        face.nod = studying || catching ? 0.06 : 0
        face.look = look
        return face
    }

    var lift: Double { 0.1 * arrival }
    var shrink: Double { Self.fullShrink * arrival }
    var bow: Double { 0.05 * cup.x * arrival }
    var dim: Double { 0.45 * arrival }
    var headTurn: (x: Double, y: Double) { (-0.09 * look.y * arrival, 0.16 * look.x * arrival) }

    func petal(toward angle: Double) -> (scale: Double, tilt: Double) {
        guard isOut else { return (0, 0) }
        var tilt = 0.0
        var scale = 0.0
        let away = hypot(position.x, position.y)
        if away >= 0.8 {
            let near = pow(max(0, cos(angle - atan2(position.y, position.x))), 14) * max(0, 1 - abs(away - 1.7) / 1.4)
            let gust = min(1, hypot(speed.x, speed.y) / 4) * 0.6 + 0.4 * buzz
            tilt -= near * gust * (0.3 + 0.1 * sin(clock * 21 + angle * 3)) * (position.z >= 0.2 ? 1 : -1)
        }
        let sat = pow(max(0, cos(angle - atan2(Self.seat.y, Self.seat.x))), 26)
        tilt -= sat * 0.34 * seat.x
        tilt += pow(max(0, cos(angle + Double.pi / 2)), 5) * 0.34 * cup.x
        let c = now
        if c > Self.keep + 0.15, c < 5.8 {
            let rise = c - Self.keep - 0.15
            let around = abs(atan2(sin(angle + Double.pi / 2), cos(angle + Double.pi / 2))) / Double.pi
            let wave = max(0, 1 - abs(rise - around * 0.9) / 0.26)
            tilt += 0.26 * wave
            scale += 0.13 * wave
        }
        return (scale * amount, tilt * amount)
    }

    var pose: AvatarErrandPose? {
        guard isOut else { return nil }
        let c = now
        let press = jelly.x * 0.2
        let size = giftSize * shown
        let laughs = joy >= 0.5
        let bee = AvatarBeePose(
            position: position,
            scale: Self.beeSize * beeShown,
            roll: roll,
            squish: squish,
            yaw: yaw,
            head: headPosition,
            headRotation: headRotation,
            buzz: buzz,
            flap: sin(clock * 74),
            feelers: (feel.x * 0.8 + 0.07 * sin(clock * 4), feel.x * 0.8 + 0.07 * sin(clock * 4 + 1.7)),
            lid: blinkAt - clock > 0.11 ? 1 : 0.1,
            laughs: laughs,
            mouth: max(joy, gasp)
        )
        let gift = AvatarGiftPose(
            cargo: cargo,
            position: giftPosition,
            rotation: giftRotation,
            scale: AvatarPoint(size * (1 - 0.7 * press), size * (1 + press), size),
            opened: Self.clamp((c - Self.land) / (Self.keep - Self.land)),
            time: clock,
            string: held ? cargo.string : 0
        )
        let puff = c - Self.land
        return AvatarErrandPose(
            bee: bee,
            gift: c < Self.gone && size > 0.02 ? gift : nil,
            puff: cargo.tickles && !leaving && puff > 0 && puff < 0.9 ? puff : nil
        )
    }
}
