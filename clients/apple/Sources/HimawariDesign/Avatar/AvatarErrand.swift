import Foundation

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
            let intoFrom: AvatarPoint = (from - before) / first
            let pastFrom: AvatarPoint = (to - before) / (first + middle)
            let leaving: AvatarPoint = (intoFrom - pastFrom + straight) * middle
            let outOfTo: AvatarPoint = (after - to) / final
            let pastTo: AvatarPoint = (after - from) / (middle + final)
            let arriving: AvatarPoint = (outOfTo - pastTo + straight) * middle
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
    var step: AvatarStep
    var position: AvatarPoint
    var rotation: AvatarPoint
    var scale: AvatarPoint
    var state: AvatarThingState
    var isHeld: Bool
}

struct AvatarPropPose: Sendable, Equatable {
    var position: AvatarPoint
    var scale: AvatarPoint
    var roll = 0.0
}

struct AvatarPropsPose: Sendable, Equatable {
    var lens: AvatarPropPose?
    var pen: AvatarPropPose?
    var stamp: AvatarPropPose?
    var back: AvatarPropPose?
    var gusts: [AvatarPropPose] = []
    var halo: (pose: AvatarPropPose, opacity: Double)?
    var sparks: (pose: AvatarPropPose, opacity: Double)?

    static func == (a: AvatarPropsPose, b: AvatarPropsPose) -> Bool {
        a.lens == b.lens && a.pen == b.pen && a.stamp == b.stamp && a.back == b.back && a.gusts == b.gusts
            && a.halo?.pose == b.halo?.pose && a.sparks?.pose == b.sparks?.pose
    }
}

struct AvatarErrandPose: Sendable, Equatable {
    var bee: AvatarBeePose
    var gift: AvatarGiftPose?
    var props: AvatarPropsPose
}

struct AvatarErrand: Sendable {
    static let headStart = 0.1
    static let fullShrink = 0.15
    static let longestTick = 0.012
    static let putAway = 0.16
    static let beeSize = 0.92
    static let giftGrowth = 1.12
    static let smallGrowth = 1.2
    static let hold = AvatarPoint(1.26, 0, 1.5)
    static let seat = AvatarPoint(-1.5, 0.46, 1.25)
    static let rest = AvatarPoint(0.02, -1.2, 1.62)
    static let home = AvatarPoint(0.6, -0.5, -1.4)
    static let hidden = AvatarPoint(0.1, 0.1, -1.4)
    static let bite = AvatarPoint(0, -0.15, 0.46)
    static let toss = 0.85
    static let land = 1.2
    static let sit = 1.86
    static let keep = land + AvatarDeed.study
    static let gone = keep + 0.45
    static let takeOff = gone - 0.05
    static let trip = gone + 0.95
    static let sent = land + 0.36 * AvatarDeed.study
    static let stillAt = land + 1.05
    static let stillBeforeItLeaves = land + 0.1 * AvatarDeed.study
    static let besideTheFlower = AvatarPoint(-1.14, 0.1, 1.75)
    static let lookingDown = (x: 0.0, y: -0.8)

    static let stay = AvatarFlightPath([
        (0, home), (0.16, AvatarPoint(1.24, -0.6, 0.6)), (0.34, AvatarPoint(1.24, -0.3, 1.4)), (0.52, hold), (0.88, hold),
        (1.12, AvatarPoint(0.9, 0.95, 1.35)), (1.42, AvatarPoint(-0.2, 1.2, 1.35)), (1.66, AvatarPoint(-1.2, 0.95, 1.35)),
        (sit, seat), (takeOff, seat), (gone + 0.12, AvatarPoint(-1.42, 0.85, 1.1)), (gone + 0.42, AvatarPoint(-0.2, 1.25, -0.4)),
        (gone + 0.72, AvatarPoint(0.6, 0.3, -1.4)), (trip, home),
    ])
    static let deliver = AvatarFlightPath([
        (0, home), (0.16, AvatarPoint(1.24, -0.6, 0.6)), (0.34, AvatarPoint(1.24, -0.3, 1.4)), (0.52, hold), (0.88, hold),
        (1.1, AvatarPoint(0.9, 0.95, 1.35)), (1.34, AvatarPoint(-0.4, 1.1, 1.5)), (1.6, besideTheFlower),
        (sent + 0.1, AvatarPoint(-1.14, 0, 1.75)), (sent + 0.45, AvatarPoint(-1.3, 0.7, 1.6)), (sent + 0.8, AvatarPoint(-0.6, 1.4, 1.5)),
        (sent + 1.15, AvatarPoint(0.8, 1.7, 1.4)), (sent + 1.6, AvatarPoint(2.9, 3, 1.2)), (sent + 1.9, AvatarPoint(3.4, 3.4, -1.4)),
        (trip - 0.3, AvatarPoint(1.8, 0.6, -1.4)), (trip, home),
    ])

    private(set) var amount = 0.0
    private(set) var step = AvatarStep.unlisted
    private var asked = AvatarStep.unlisted
    private var leaving = false
    private(set) var clock = 0.0
    private var start = -headStart
    private var before = 0.0
    private var kept = 1.0
    private var shown = 1.0
    private var look = (x: 0.0, y: 0.0)
    private var aim = (x: 0.0, y: -0.8)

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
    private var seated = AvatarSpring(0, 150, 7)
    private var cup = AvatarSpring(0, 130, 8)
    private var jelly = AvatarSpring(0, 260, 9)

    private var giftPosition = AvatarPoint.zero
    private var giftRotation = AvatarPoint.zero
    private var giftScale = AvatarPoint.zero
    private var giftIsHeld = true
    private var giftIsOut = false
    private var tossedFrom = AvatarPoint.zero
    private var thing = AvatarThingState()
    private var handling = AvatarHandling()

    var isOut: Bool { amount > 0 }
    var now: Double { (clock - start).truncatingRemainder(dividingBy: Self.trip) }
    private var progress: Double { Self.clamp((now - Self.land) / AvatarDeed.study) }
    private var arrival: Double { Self.span(amount, 0.1, 0.5) }
    private var stays: Bool { !step.deed.isFlownAway }

    static func clamp(_ value: Double) -> Double { min(1, max(0, value)) }
    static func span(_ value: Double, _ from: Double, _ to: Double) -> Double { AvatarMotion.ease((value - from) / (to - from)) }
    static func mix(_ a: Double, _ b: Double, _ amount: Double) -> Double { a + (b - a) * amount }

    mutating func want(_ next: AvatarStep) {
        asked = next
    }

    private mutating func fetch() {
        step = asked
        start = clock - Self.headStart
        before = Self.headStart
        kept = 1
        cup.to = 0
    }

    private mutating func restart() {
        clock = 0
        fetch()
        before = 0
        shown = 1
        seated = AvatarSpring(0, 150, 7)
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
        let acted = (stays ? Self.stillAt : Self.stillBeforeItLeaves) - Self.headStart
        let ticks = Int((acted / Self.longestTick).rounded(.up))
        for _ in 0 ..< ticks { tick(acted / Double(ticks)) }
        if !stays { (position, speed) = (Self.besideTheFlower, .zero) }
        if look.y > Self.lookingDown.y / 2 { look = Self.lookingDown }
        blinkAt = clock + 1
    }

    private mutating func tick(_ dt: Double) {
        clock += dt
        if step != asked, !leaving {
            kept = max(0, kept - dt / Self.putAway)
            if kept == 0 { fetch() }
        } else {
            kept = min(1, kept + dt / Self.putAway)
        }
        let c = now
        let passed: (Double) -> Bool = { [before] mark in before < mark && c >= mark && c < mark + 0.6 }
        if passed(0.44) { squash.v -= 5 }
        if passed(Self.toss) {
            squash.v += 9
            speed.y += 1.4
        }
        if passed(Self.land) {
            cup.v += 9
            jelly.v -= 11
        }
        if stays, passed(Self.sit) {
            seated.v += 7
            squash.v -= 10
        }
        if stays, passed(Self.takeOff) {
            seated.v -= 9
            squash.v += 9
        }
        if passed(Self.keep) {
            cup.v -= 8
            jelly.v += 9
        }
        before = c
        seated.to = stays && c >= Self.sit && c < Self.takeOff ? 1 : 0
        cup.to = c >= Self.land - 0.3 && c < Self.keep ? 1 : 0
        seated.step(dt)
        cup.step(dt)
        jelly.step(dt)
        shown = leaving ? min(shown, Self.clamp(amount * 2.4 - 0.9)) : min(1, shown + dt * 4)
        fly(at: c, dt)
        gaze(at: c, dt)
        carry(at: c)
    }

    private func windUp(at c: Double) -> Double {
        c > Self.toss - 0.28 && c < Self.toss ? sin((c - Self.toss + 0.28) / 0.28 * Double.pi) : 0
    }

    private mutating func fly(at c: Double, _ dt: Double) {
        let held = c < Self.toss
        let sits = stays && c >= Self.sit && c < Self.takeOff && !leaving
        let wind = windUp(at: c)
        let cheer = sits && c > Self.keep ? abs(sin((c - Self.keep) * 8.4)) : 0
        var goal = (stays ? Self.stay : Self.deliver).point(at: c)
        if held, c > 0.35 { goal.y += 0.06 * sin(clock * 6.4) }
        goal.x += 0.13 * wind
        goal.y += 0.1 * wind
        if sits { goal.y += 0.13 * cheer - 0.05 * seated.x + (step.deed == .run ? 0.04 * abs(sin(clock * 7)) : 0) }
        if leaving { goal = Self.hidden }
        perched = sits && cheer == 0
        if !perched {
            goal.y += 0.055 * sin(clock * 7.3) + 0.03 * sin(clock * 12.1)
            goal.x += 0.035 * sin(clock * 5.1 + 1)
        }
        let pull: Double = leaving ? 60 : sits ? 170 : 125
        let drag: Double = leaving ? 12 : sits ? 17 : 15
        let drawn: AvatarPoint = (goal - position) * pull
        speed += (drawn - speed * drag) * dt
        position += speed * dt
        let crouching = sits && c > Self.gone - 0.25
        squash.to = crouching ? -1 : 0
        swing.to = max(-0.9, min(0.9, -speed.x * 0.16))
        feel.to = max(-0.8, min(0.8, -speed.x * 0.14))
        squash.step(dt)
        swing.step(dt)
        feel.step(dt)

        let ease: (Double) -> Double = { 1 - exp(-dt * $0) }
        let fetching = c > 0.4 && c < Self.toss + 0.1
        let facing: Double = if fetching {
            -1
        } else if sits || (!stays && c > 1.4 && c < Self.sent + 0.6) {
            1
        } else if abs(speed.x) > 0.35 {
            speed.x > 0 ? 1 : -1
        } else {
            yaw > -Double.pi / 2 ? 1 : -1
        }
        yaw += ((facing > 0 ? 0 : -Double.pi) - yaw) * ease(9)
        let glance = c > 0.3 && c < Self.toss + 0.1 ? -0.32 : sits ? 0.4 : facing * 0.5
        beeLook.x += (glance - beeLook.x) * ease(8)
        beeLook.y += ((held ? 0.1 : sits && c < Self.keep ? -0.8 : -0.1) - beeLook.y) * ease(8)
        let lean = perched ? 0 : max(-0.55, min(0.55, -speed.x * 0.1 + facing * speed.y * 0.07))
        roll += (lean - 0.2 * wind - roll) * ease(12)
        buzz += ((perched && !crouching ? 0 : 1) - buzz) * ease(11)
        let delivering = !stays && c >= Self.sent && c < Self.sent + 1.9
        let glad = (c > Self.toss + 0.1 && c < 1.4) || c > Self.keep || delivering
        joy += ((glad ? 1 : 0) - joy) * ease(14)
        gasp = c >= Self.toss && c < Self.toss + 0.25 ? 0.8 : 0
        if clock > blinkAt { blinkAt = clock + 1.8 + 1.3 * (0.5 + 0.5 * sin(clock * 9.7)) }
    }

    private mutating func gaze(at c: Double, _ dt: Double) {
        let toward: (Double) -> Double = { 1 - pow(1 - $0, dt * 30) }
        if c < 0.35 || c > Self.gone + 0.3 {
            stare(x: 0.6, y: -0.4, toward(0.1))
        } else if c < Self.toss {
            let front = max(0.25, min(1, (position.z + 1.2) / 1.6))
            stare(x: max(-1, min(1, position.x * 0.62)) * front, y: max(-1, min(1, position.y * 0.62)) * front, toward(0.2))
        } else if c < Self.land {
            stare(x: giftPosition.x * 0.8, y: giftPosition.y * 0.75, toward(0.3))
        } else if c < Self.keep {
            stare(x: aim.x, y: aim.y, toward(0.22))
        }
    }

    private mutating func stare(x: Double, y: Double, _ amount: Double) {
        look.x += (x - look.x) * amount
        look.y += (y - look.y) * amount
    }

    private var mouth: AvatarPoint {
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
        let studying = c >= Self.land && c < Self.keep
        let deed = step.deed
        thing = AvatarThingState(ink: deed.startsEmpty ? 0 : 1, time: clock)
        handling = AvatarHandling()
        if c >= Self.land {
            deed.handle(progress, at: clock, thing: &thing, &handling)
        } else if deed.startsEmpty {
            handling.size = 0.62
        }
        aim = handling.look
        giftIsHeld = c < Self.toss || handling.given >= 1
        giftIsOut = !handling.isGone && c < (stays ? Self.gone : Self.sent + 1.75)
        var size = handling.size * Self.giftGrowth * Self.smallGrowth
        if giftIsHeld {
            let sway = swing.x * 0.9 - windUp(at: c) * 0.35
            size *= 0.88
            let drop = (step.thing.hang + 0.05) * size
            let mouth = mouth
            giftPosition = AvatarPoint(mouth.x + sin(sway) * drop, mouth.y - cos(sway) * drop, mouth.z + 0.08)
            giftRotation = AvatarPoint(0, 0, sway)
            if c < Self.toss {
                tossedFrom = giftPosition
                size *= Self.clamp((c - 0.04) * 7)
            }
        } else if c < Self.land {
            let flown = (c - Self.toss) / (Self.land - Self.toss)
            giftPosition = tossedFrom + (Self.rest - tossedFrom) * flown
            giftPosition.y += 1.7 * flown * (1 - flown)
            size *= Self.mix(0.88, 1, flown)
            giftRotation = AvatarPoint(0, 0, step.thing.tumbles ? AvatarMotion.ease(flown) * Double.pi * 2 : 0)
        } else if studying {
            giftPosition = Self.rest + AvatarPoint(handling.x, handling.y - 0.05 * cup.x, handling.z)
            if handling.given > 0 {
                let e = handling.given
                var mouth = mouth
                mouth.y -= (step.thing.hang + 0.05) * size * 0.88
                giftPosition += (mouth - giftPosition) * e
                giftPosition.y += 0.9 * e * (1 - e)
            }
            giftRotation = AvatarPoint(-0.08, handling.turn, handling.roll + 0.03 * sin(clock * 2.2))
        } else {
            let taken = Self.clamp((c - Self.keep) / (Self.gone - Self.keep))
            let sunk = AvatarMotion.ease((taken - 0.2) / 0.8)
            giftPosition = AvatarPoint(
                Self.rest.x,
                Self.rest.y + 0.4 * sin(min(1, taken * 1.25) * Double.pi),
                Self.mix(Self.rest.z, 0.55, sunk)
            )
            giftRotation = AvatarPoint(-0.08 - 0.5 * sunk, 0, 0)
            size *= 1 - 0.85 * sunk
        }
        let press = jelly.x * 0.2
        size *= kept * shown
        giftScale = AvatarPoint(size * (1 - 0.7 * press) * handling.wide, size * (1 + press) * handling.tall, size)
    }

    func face(_ to: inout AvatarAim) {
        let c = now
        to.wide = 0.78
        to.tongue = 0.3
        to.spinSpeed = 0.02
        if c >= Self.land, c < Self.keep {
            step.deed.face(progress, at: clock, &to)
        } else if c < Self.land {
            to.open = 0.2
            to.browUp = 0.7
            to.eyeSize = 1.1
            to.blush = 0.7
            to.round = 0.3
        } else {
            to.open = 0.35 * (1 - Self.span(c, Self.gone, Self.trip))
            to.arc = c < Self.gone + 0.2 ? 1 : 0
            to.blush = 1
            to.bloom = 0.5 * (1 - Self.span(c, Self.keep, Self.gone + 0.3))
        }
        to.lookX = look.x
        to.lookY = look.y
    }

    var grip: AvatarGrip {
        let c = now
        guard c >= Self.land - 0.35, c < Self.keep + 0.1, !leaving else { return .rest }
        return c >= Self.land && c < Self.keep ? step.deed.grip : .cup
    }

    var stage: Double { Self.span(amount, 0.05, 0.9) }
    var rise: Double { AvatarMotion.ease(amount) }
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
        tilt -= pow(max(0, cos(angle - atan2(Self.seat.y, Self.seat.x))), 26) * 0.34 * seated.x
        tilt += pow(max(0, cos(angle + Double.pi / 2)), 5) * 0.34 * cup.x
        let rise = now - Self.keep - 0.1
        if rise > 0, rise < 1.3 {
            let around = abs(atan2(sin(angle + Double.pi / 2), cos(angle + Double.pi / 2))) / Double.pi
            let wave = max(0, 1 - abs(rise - around * 0.9) / 0.26)
            tilt += 0.26 * wave
            scale += 0.13 * wave
        }
        return (scale * amount, tilt * amount)
    }

    var pose: AvatarErrandPose? {
        guard isOut else { return nil }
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
            laughs: joy >= 0.5,
            mouth: max(joy, gasp)
        )
        let gift = AvatarGiftPose(
            step: step,
            position: giftPosition,
            rotation: giftRotation,
            scale: giftScale,
            state: thing,
            isHeld: giftIsHeld
        )
        let isSeen = giftIsOut && giftScale.z > 0.02
        return AvatarErrandPose(bee: bee, gift: isSeen ? gift : nil, props: isSeen ? props : AvatarPropsPose())
    }

    private var props: AvatarPropsPose {
        let c = now
        var props = AvatarPropsPose()
        let burst = handling.spark > 0 ? handling.spark : step.thing == .pollen && c > Self.land && c < Self.land + 0.9 ? (c - Self.land) / 0.9 : 0
        if burst > 0 {
            let flown = 1 - exp(-burst * 4)
            let place = AvatarPoint(giftPosition.x, giftPosition.y + 0.1, Self.rest.z + 0.1)
            props.sparks = (AvatarPropPose(position: place, scale: AvatarPoint(flown, flown, flown)), min(1, (1 - burst) * 3) * kept)
        }
        guard c >= Self.land, c < Self.keep else { return props }
        let size = giftScale.z
        func beside(_ amount: Double, _ x: Double, _ y: Double, _ z: Double) -> AvatarPropPose? {
            guard amount > 0.02 else { return nil }
            let grown = amount * Self.smallGrowth * kept * shown
            return AvatarPropPose(position: giftPosition + AvatarPoint(x * size, y * size, z), scale: AvatarPoint(grown, grown, grown))
        }
        props.lens = beside(handling.lens, handling.lensAt.x, handling.lensAt.y, 0.42)
        props.pen = beside(handling.pen, handling.penAt.x, handling.penAt.y, 0.18)
        props.stamp = beside(handling.stamp, 0.3, -0.2 + 1.1 * handling.stampHeight, 0.34 + 0.3 * handling.stampHeight)
        if var back = beside(handling.back, 0, 0, 0) {
            back.position = Self.rest + AvatarPoint(0, 0.34, 0.1)
            back.roll = progress * 11
            props.back = back
        }
        if handling.gust > 0.02 {
            props.gusts = (0 ..< 3).map { index in
                let blown = (clock * 2.4 + Double(index) * 0.23).truncatingRemainder(dividingBy: 1)
                return AvatarPropPose(
                    position: AvatarPoint(0.25 + blown * 0.55, -0.62, 1.75),
                    scale: AvatarPoint(handling.gust * (0.4 + 0.8 * blown), handling.gust, 1),
                    roll: -0.1
                )
            }
        }
        if handling.halo > 0.02 {
            let grown = 0.95 + 0.12 * sin(clock * 7)
            props.halo = (
                AvatarPropPose(position: giftPosition - AvatarPoint(0, 0, 0.25), scale: AvatarPoint(grown, grown, 1)),
                0.6 * handling.halo * (0.75 + 0.25 * sin(clock * 7)) * kept
            )
        }
        return props
    }
}
