#if os(iOS) || os(macOS)
import Foundation
import SceneKit
import simd

final class AvatarToy {
    let node = SCNNode()
    private var act: (AvatarThingState) -> Void = { _ in }

    func shows(_ act: @escaping (AvatarThingState) -> Void) -> AvatarToy {
        self.act = act
        return self
    }

    func show(_ state: AvatarThingState) { act(state) }
}

final class AvatarToolkit {
    typealias Clay = AvatarMesh

    let clay: SCNMaterial
    let paper: SCNMaterial
    let glossy: SCNMaterial
    let metal: SCNMaterial
    let glass: SCNMaterial
    let plush: SCNMaterial
    let fluff: SCNMaterial

    init(plush: SCNMaterial, fluff: SCNMaterial) {
        self.plush = plush
        self.fluff = fluff
        clay = AvatarSkin.toy(roughness: 0.42, coat: 0.45, coatRoughness: 0.3, glow: 0.12)
        paper = AvatarSkin.toy(roughness: 0.6, coat: 0.2, coatRoughness: 0.3, glow: 0.1)
        glossy = AvatarSkin.toy(roughness: 0.32, coat: 0.9, coatRoughness: 0.12, glow: 0.12)
        metal = AvatarSkin.toy(roughness: 0.22, coat: 0.45, coatRoughness: 0.3, glow: 0.12)
        metal.metalness.contents = 0.3
        glass = AvatarSkin.toy(roughness: 0.08, coat: 1, coatRoughness: 0.05, glow: 0.12)
        glass.writesToDepthBuffer = false
        glass.isDoubleSided = true
    }

    private func part(_ meshes: Clay..., of material: SCNMaterial? = nil, order: Int = 0) -> SCNNode {
        AvatarScene.part(Clay.joined(meshes), material ?? clay, order: order)
    }

    private func hinge(_ x: Float, _ y: Float, _ z: Float, in parent: SCNNode, _ children: SCNNode...) -> SCNNode {
        let node = SCNNode()
        node.simdPosition = SIMD3(x, y, z)
        for child in children { node.addChildNode(child) }
        parent.addChildNode(node)
        return node
    }

    private func line(_ x: Float, _ y: Float, _ z: Float, _ width: Float, _ height: Float, _ color: UInt32, in parent: SCNNode) -> SCNNode {
        let node = part(Clay.box(width, height, height / 2.2, 0.01, color).placed(width / 2, 0))
        node.simdPosition = SIMD3(x, y, z)
        parent.addChildNode(node)
        return node
    }

    private static func clamp(_ value: Double) -> Double { AvatarErrand.clamp(value) }

    private static func grow(_ node: SCNNode, _ size: Double) {
        node.isHidden = size < 0.01
        node.simdScale = SIMD3(repeating: Float(max(0.01, size)))
    }

    private static func write(_ lines: [SCNNode], _ ink: Double) {
        for (index, line) in lines.enumerated() {
            let written = clamp(ink * Double(lines.count) - Double(index))
            line.isHidden = written < 0.02
            line.simdScale = SIMD3(Float(max(0.02, written)), 1, 1)
        }
    }

    private static func turn(_ node: SCNNode, x: Double = 0, y: Double = 0, z: Double = 0) {
        node.turn(SIMD3(Float(x), Float(y), Float(z)))
    }

    private static func put(_ node: SCNNode, _ x: Double, _ y: Double, _ z: Double) {
        node.simdPosition = SIMD3(Float(x), Float(y), Float(z))
    }

    func make(_ thing: AvatarThing) -> AvatarToy {
        switch thing {
        case .paper: page()
        case .folder: folder()
        case .terminal: terminal()
        case .globe: globe()
        case .window: window()
        case .key: key()
        case .pinwheel: pinwheel()
        case .diary: diary()
        case .bubble: bubble()
        case .letter: letter()
        case .handset: handset()
        case .cards: cards()
        case .laptop: laptop()
        case .blocks: blocks()
        case .coin: coin()
        case .helper: helper()
        case .board: board()
        case .mirror: mirror()
        case .note: note()
        case .calendar: calendar()
        case .bell: bell()
        case .checklist: checklist()
        case .clock: clock()
        case .scroll: scroll()
        case .toolbox: toolbox()
        case .crate: crate()
        case .watch: watch()
        case .mobile: mobile()
        case .jigsaw: jigsaw()
        case .toggle: toggle()
        case .bulb: bulb()
        case .flask: flask()
        case .medal: medal()
        case .safe: safe()
        case .pollen: pollen()
        }
    }

    private func page() -> AvatarToy {
        let toy = AvatarToy()
        let (w, h, fold): (Float, Float, Float) = (0.32, 0.4, 0.17)
        let sheet: Clay.Outline = [
            SIMD2(-w, -h + 0.05), SIMD2(-w + 0.015, -h + 0.015), SIMD2(-w + 0.05, -h), SIMD2(w - 0.05, -h), SIMD2(w - 0.015, -h + 0.015), SIMD2(w, -h + 0.05),
            SIMD2(w, h - fold), SIMD2(w - fold, h), SIMD2(-w + 0.05, h), SIMD2(-w + 0.015, h - 0.015), SIMD2(-w, h - 0.05),
        ]
        let corner: Clay.Outline = [SIMD2(w - fold, h), SIMD2(w - fold + 0.012, h - fold + 0.02), SIMD2(w, h - fold)]
        toy.node.addChildNode(part(
            Clay.slab(sheet.map { $0 * SIMD2(1.045, 1.036) }, from: .zero, depth: 0.012, 0xE9C58D, bevel: 0.012).placed(0, 0, -0.024),
            Clay.slab(sheet, from: .zero, depth: 0.02, 0xFFFDF6, bevel: 0.012).placed(0, 0, 0.01),
            Clay.slab(corner, depth: 0.012, 0xF2CF96, bevel: 0.004).placed(0, 0, 0.036),
            of: paper
        ))
        let lines = [line(-0.23, 0.2, 0.036, 0.28, 0.085, 0x4FA257, in: toy.node)] + [(0.045, 0.46), (-0.075, 0.46), (-0.195, 0.32)].map { (y: Float, width: Float) in
            line(-0.23, y, 0.036, width, 0.055, 0xC99A62, in: toy.node)
        }
        return toy.shows { Self.write(lines, $0.ink) }
    }

    private func folder() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.box(0.94, 0.64, 0.07, 0.03, 0x2F86D6), Clay.box(0.36, 0.2, 0.06, 0.03, 0x2F86D6).placed(-0.27, 0.32)))
        let sheets = [(UInt32(0xFFFFFF), Float(-0.05), Float(0.05)), (0xEAF4FF, 0.08, -0.04)].map { color, x, lean -> SCNNode in
            let z: Float = 0.03 + abs(x) * 0.2
            return hinge(x, 0, z, in: toy.node, part(Clay.box(0.62, 0.54, 0.04, 0.012, color).placed(0, 0, 0, turned: SIMD3(0, 0, lean))))
        }
        let front = hinge(0, -0.33, 0.09, in: toy.node, part(Clay.box(0.98, 0.54, 0.08, 0.03, 0x5DB2F5).placed(0, 0.27)))
        return toy.shows { s in
            Self.turn(front, x: 0.12 + 0.55 * s.open)
            for (index, sheet) in sheets.enumerated() { sheet.simdPosition.y = Float(0.06 + (0.24 + 0.1 * Double(index)) * s.open * s.ink) }
        }
    }

    private func terminal() -> AvatarToy {
        let toy = AvatarToy()
        let lights = [UInt32(0xFF6A5C), 0xFFC63A, 0x57D163].enumerated().map { Clay.ball(0.035, $1, around: 8, down: 6).placed(-0.4 + Float($0) * 0.1, 0.3, 0.085) }
        toy.node.addChildNode(part(
            Clay.box(1, 0.74, 0.1, 0.05, 0x22303F), Clay.box(1, 0.13, 0.06, 0.02, 0x4A6076).placed(0, 0.3, 0.05), Clay.joined(lights),
            Clay.rope([SIMD3(-0.36, 0.14, 0.06), SIMD3(-0.24, 0.05, 0.06), SIMD3(-0.36, -0.04, 0.06)], 0.028, 0x6DF08A)
        ))
        let spots: [(x: Double, y: Double, width: Double)] = [(-0.14, 0.05, 0.46), (-0.36, -0.12, 0.58), (-0.36, -0.25, 0.36)]
        let lines = spots.map { line(Float($0.x), Float($0.y), 0.045, Float($0.width), 0.06, 0xD8F3E0, in: toy.node) }
        let cursor = part(Clay.box(0.07, 0.1, 0.02, 0.02, 0x6DF08A))
        toy.node.addChildNode(cursor)
        return toy.shows { s in
            let typed = Self.clamp(s.busy ? (s.time * 0.9).truncatingRemainder(dividingBy: 1.15) : s.ink)
            Self.write(lines, typed)
            let row = min(2, Int(typed * 3))
            Self.put(cursor, spots[row].x + spots[row].width * Self.clamp(typed * 3 - Double(row)) + 0.08, spots[row].y, 0.05)
            cursor.isHidden = sin(s.time * 9) <= -0.3
        }
    }

    private func globe() -> AvatarToy {
        let toy = AvatarToy()
        var earth = Clay()
        earth.painted(0.36, around: 40, down: 24, color: AvatarCourierLook.globe)
        let ball = part(earth, of: glossy)
        let tufts: [(x: Float, y: Float, size: Float)] = [(-0.075, 0, 0.055), (0, 0.018, 0.075), (0.08, 0, 0.05)]
        let puff = Clay.joined(tufts.map { Clay.ball($0.size, 0xFFFFFF, squash: SIMD3(1, 1, 0.6), around: 10, down: 7).placed($0.x, $0.y) })
        let places: [(angle: Float, up: Float)] = [(0.5, 0.35), (2.7, -0.1), (4.6, 0.25)]
        let puffs = places.map { angle, up -> Clay in
            let out: Float = cos(up) * 0.405
            return puff.placed(sin(angle) * out, sin(up) * 0.405, cos(angle) * out, turned: SIMD3(0, angle, 0))
        }
        let clouds = part(Clay.joined(puffs), of: paper)
        let axis = hinge(0, 0, 0, in: toy.node, ball, clouds)
        axis.turn(SIMD3(0, 0, -0.36))
        return toy.shows { s in
            let whirl = 9 * AvatarMotion.ease((s.busy ? (s.time * 0.3).truncatingRemainder(dividingBy: 1) : s.ink) / 0.75)
            Self.turn(ball, y: s.time * 0.9 + whirl)
            Self.turn(clouds, y: s.time * 0.5 + whirl * 0.6)
        }
    }

    private func window() -> AvatarToy {
        let toy = AvatarToy()
        let buttons = (0 ..< 3).map { Clay.ball(0.03, 0xFFF3EC, around: 8, down: 6).placed(-0.43 + Float($0) * 0.09, 0.3, 0.075) }
        toy.node.addChildNode(part(
            Clay.box(1.02, 0.78, 0.09, 0.04, 0xFFFFFF), Clay.box(1.02, 0.17, 0.08, 0.02, 0xFF7A4D).placed(0, 0.3, 0.045),
            Clay.box(0.62, 0.075, 0.035, 0.01, 0xFFF3EC).placed(0.12, 0.3, 0.07), Clay.joined(buttons)
        ))
        let roll = hinge(0, 0, 0, in: toy.node, part(Clay.box(0.36, 0.28, 0.05, 0.014, 0x7CC4F7).placed(-0.24, 0.02, 0.045)))
        let lines = [(0.03, 0.1, 0.38), (0.03, -0.01, 0.3), (-0.42, -0.22, 0.82)].map { (x: Float, y: Float, width: Float) in line(x, y, 0.045, width, 0.06, 0xC3CBD6, in: roll) }
        let arrow = part(Clay.slab([SIMD2(0, 0), SIMD2(0.2, -0.13), SIMD2(0.1, -0.15), SIMD2(0.05, -0.25)], from: SIMD2(0.07, -0.12), depth: 0.03, 0x1F2A36))
        toy.node.addChildNode(arrow)
        return toy.shows { s in
            Self.write(lines, s.ink)
            Self.put(roll, 0, 0.035 * sin(s.time * 3) * s.open, 0)
            Self.put(arrow, 0.1 + 0.2 * sin(s.time * 2.1), -0.02 + 0.12 * cos(s.time * 1.7), 0.12)
        }
    }

    private func letter() -> AvatarToy {
        let toy = AvatarToy()
        let (w, h): (Float, Float) = (0.43, 0.29)
        toy.node.addChildNode(part(Clay.box(0.86, 0.58, 0.06, 0.02, 0xF3CF94).placed(0, 0, -0.04), of: paper))
        let page = part(
            Clay.box(0.74, 0.534, 0.04, 0.012, 0xFFFFFF), Clay.box(0.5, 0.045, 0.02, 0.004, 0xE59A6F).placed(0, 0.13, 0.02),
            Clay.box(0.34, 0.045, 0.02, 0.004, 0xE59A6F).placed(-0.08, 0.03, 0.02), of: paper
        )
        toy.node.addChildNode(page)
        let pocket: Clay.Outline = [
            SIMD2(-w, h - 0.05), SIMD2(-w, -h + 0.06), SIMD2(-w + 0.018, -h + 0.018), SIMD2(-w + 0.06, -h), SIMD2(w - 0.06, -h),
            SIMD2(w - 0.018, -h + 0.018), SIMD2(w, -h + 0.06), SIMD2(w, h - 0.05), SIMD2(0, -0.05),
        ]
        toy.node.addChildNode(part(Clay.slab(pocket, from: SIMD2(0, -0.17), depth: 0.014, 0xFFF2D8, bevel: 0.01).placed(0, 0, 0.021), of: paper))
        let lid: Clay.Outline = [
            SIMD2(w - 0.02, 0), SIMD2(-w + 0.02, 0), SIMD2(-0.24, -0.16), SIMD2(-0.13, -0.26), SIMD2(-0.05, -0.32), SIMD2(0, -0.335),
            SIMD2(0.05, -0.32), SIMD2(0.13, -0.26), SIMD2(0.24, -0.16),
        ]
        let flap = part(
            Clay.slab(lid, from: SIMD2(0, -0.12), depth: 0.012, 0xFFE2B0, bevel: 0.008).placed(0, 0, 0.006),
            Clay.ball(0.085, 0xF0533C, squash: SIMD3(1, 1, 0.41), around: 16, down: 10).placed(0, -0.29, 0.025), of: paper
        )
        toy.node.addChildNode(flap)
        return toy.shows { s in
            let u = s.open > 0.01 ? 0.06 + 0.4 * s.open : 0
            let open = AvatarErrand.span(u, 0.06, 0.3)
            let rise = Self.clamp((u - 0.24) / 0.2)
            Self.turn(flap, x: -open * 2.85)
            Self.put(flap, 0, 0.27, AvatarErrand.mix(0.04, -0.04, open))
            let stretch: Double = 1 + 0.18 * sin(rise * Double.pi)
            Self.put(page, 0, 0.36 * AvatarMotion.ease(rise) * stretch, -0.012)
        }
    }

    private func handset() -> AvatarToy {
        let toy = AvatarToy()
        let ends = [Float(-1), 1].map { Clay.ball(0.15, 0xFF5D6C, squash: SIMD3(1.15, 0.85, 1.2)).placed($0 * 0.34, -0.05, 0.02) }
        let body = part(Clay.ring(0.34, 0.1, 0xFF5D6C, arc: .pi, around: 14), Clay.joined(ends))
        body.simdPosition = SIMD3(0, -0.1, 0)
        toy.node.addChildNode(body)
        let waves = [Float(0.46), 0.6].map { radius in
            let wave = part(Clay.ring(radius, 0.028, 0xFFFFFF, arc: 0.9, around: 10).placed(0, -0.05, 0, turned: SIMD3(0, 0, 0.7)))
            toy.node.addChildNode(wave)
            return wave
        }
        return toy.shows { s in
            let shake: Double = s.busy ? 0.14 * sin(s.time * 17) * max(0, sin(s.time * 3.2)) : 0
            Self.turn(body, z: 0.5 + shake)
            for (index, wave) in waves.enumerated() {
                let beat: Double = sin(s.time * 6 - Double(index) * 1.2)
                wave.isHidden = !s.busy || beat <= -0.1
            }
        }
    }

    private func bubble() -> AvatarToy {
        let toy = AvatarToy()
        func talk(_ w: Float, _ h: Float, _ color: UInt32, _ side: Float) -> Clay {
            Clay.joined([
                Clay.box(w, h, h / 2.1, 0.09, color),
                Clay.slab([SIMD2(side * 0.02, -h / 2 + 0.05), SIMD2(side * 0.22, -h / 2 + 0.05), SIMD2(side * 0.24, -h / 2 - 0.13)], depth: 0.07, color),
            ])
        }
        let mine = hinge(-0.08, 0.1, 0, in: toy.node, part(talk(0.8, 0.46, 0x22B8A6, -1)))
        let dots = [Float(-0.17), 0, 0.17].map { hinge($0, 0, 0.085, in: mine, part(Clay.ball(0.052, 0xFFFFFF, around: 10, down: 7))) }
        let theirs = part(talk(0.5, 0.32, 0xFFFFFF, 1))
        theirs.simdPosition = SIMD3(0.28, -0.2, 0.13)
        toy.node.addChildNode(theirs)
        return toy.shows { s in
            for (index, dot) in dots.enumerated() {
                let hop: Double = max(0, sin(s.time * 6 - Double(index) * 0.8))
                dot.simdPosition.y = Float(0.05 * hop)
                dot.isHidden = s.ink * 3 <= Double(index)
            }
            Self.grow(theirs, s.open)
        }
    }

    private func diary() -> AvatarToy {
        let toy = AvatarToy()
        let book = hinge(0, 0, 0, in: toy.node, part(Clay.box(0.68, 0.84, 0.07, 0.05, 0x9B4FD0), Clay.box(0.6, 0.76, 0.04, 0.05, 0xFFFAF0).placed(0.02, 0, 0.06)))
        let lines = [(0.2, 0.42), (0.08, 0.42), (-0.04, 0.3)].map { (y: Float, width: Float) in line(-0.21, y, 0.1, width, 0.05, 0xC9A6E4, in: book) }
        let seed = part(Clay.heart(0.09, 0.02, 0xFF6F91))
        seed.simdPosition = SIMD3(0, -0.22, 0.1)
        book.addChildNode(seed)
        let cover = hinge(-0.34, 0, 0.13, in: book, part(
            Clay.box(0.68, 0.84, 0.07, 0.035, 0xB468E6).placed(0.34, 0), Clay.heart(0.19, 0.03, 0xFFD9E4).placed(0.35, 0, 0.035),
            Clay.box(0.07, 0.84, 0.02, 0.05, 0x7A35AB).placed(0.08, 0, 0.004)
        ))
        return toy.shows { s in
            Self.put(book, 0.3 * s.open, 0, 0)
            Self.turn(cover, y: -2.5 * s.open)
            Self.write(lines, s.ink)
            Self.grow(seed, Self.clamp(s.ink * 3 - 2) * (1 + 0.12 * sin(s.time * 7)))
        }
    }

    private func cards() -> AvatarToy {
        let toy = AvatarToy()
        let cards = [(UInt32(0xFF8A5C), -1.0), (0x4FB3F2, 0), (0x7CCF5F, 1)].map { color, place in
            let card = part(
                Clay.box(0.44, 0.64, 0.07, 0.03, 0xFFFFFF).placed(0, 0.5), Clay.box(0.34, 0.3, 0.05, 0.012, color).placed(0, 0.6, 0.03),
                Clay.box(0.28, 0.06, 0.025, 0.012, 0xCFD6DE).placed(0, 0.33, 0.03)
            )
            toy.node.addChildNode(card)
            return (node: card, place: place)
        }
        return toy.shows { s in
            for card in cards {
                let fan: Double = 0.52 * (0.25 + 0.75 * s.open)
                let hop: Double = s.busy ? 0.07 * max(0, sin(s.time * 4 - card.place * 1.6)) : 0
                Self.turn(card.node, z: -card.place * fan)
                Self.put(card.node, 0, hop - 0.52, card.place * 0.045)
            }
        }
    }

    private func checklist() -> AvatarToy {
        let toy = AvatarToy()
        let rows = [Float(0.17), -0.06, -0.29]
        let dots = rows.enumerated().map { Clay.disc(0.078, 0.014, $0 == 2 ? 0xD5DDE6 : 0x35B56A).placed(-0.22, $1, 0.035) }
        toy.node.addChildNode(part(Clay.box(0.72, 0.88, 0.07, 0.035, 0xFFFFFF), Clay.box(0.72, 0.13, 0.06, 0.014, 0x3F8CF0).placed(0, 0.375, 0.03), Clay.joined(dots)))
        let lines = rows.map { y in (tick: hinge(-0.22, y, 0.065, in: toy.node, part(Clay.tick(0.085, 0xFFFFFF))), bar: line(-0.09, y, 0.025, 0.36, 0.06, 0xC3CBD6, in: toy.node)) }
        return toy.shows { s in
            for (index, row) in lines.enumerated() {
                let v = Self.clamp(s.ink * 3 - Double(index))
                Self.write([row.bar], v * 1.6)
                Self.grow(row.tick, index < 2 || s.done ? Self.clamp(v * 2 - 1) : 0)
            }
        }
    }

    private func clock() -> AvatarToy {
        let toy = AvatarToy()
        let bells = [Float(-1), 1].map { Clay.ball(0.13, 0xFF6A5C, squash: SIMD3(1, 0.7, 0.8)).placed($0 * 0.24, 0.33, 0, turned: SIMD3(0, 0, -$0 * 0.62)) }
        let feet = [Float(-1), 1].map { Clay.ball(0.06, 0x1B8F78, around: 8, down: 6).placed($0 * 0.23, -0.33) }
        let body = hinge(0, 0, 0, in: toy.node, part(Clay.disc(0.35, 0.1, 0x25B89A), Clay.disc(0.275, 0.02, 0xFFFFFF).placed(0, 0, 0.065), Clay.joined(bells), Clay.joined(feet)))
        let hands = [(Float(0.21), Float(0.045)), (0.14, 0.055)].map { length, width in
            hinge(0, 0, 0.1, in: body, part(Clay.box(width, length, width / 2.2, 0.02, 0x25333D).placed(0, length / 2)))
        }
        return toy.shows { s in
            let pace: Double = s.busy ? 4.2 : 0.7
            Self.turn(hands[0], z: -s.ink * 9 - s.time * pace)
            Self.turn(hands[1], z: -1.2 - s.ink * 0.9)
            let shake: Double = s.ring ? 0.13 * sin(s.time * 18) * max(0, sin(s.time * 4)) : 0
            Self.turn(body, z: shake)
        }
    }

    private func calendar() -> AvatarToy {
        let toy = AvatarToy()
        let loops = [Float(-0.22), 0.22].map { Clay.box(0.06, 0.16, 0.028, 0.05, 0x7A2A22).placed($0, 0.41, 0.05) }
        toy.node.addChildNode(part(Clay.box(0.84, 0.8, 0.08, 0.05, 0xFFFFFF), Clay.box(0.84, 0.21, 0.07, 0.02, 0xF2503F).placed(0, 0.3, 0.045), Clay.joined(loops)))
        let days = (0 ..< 9).map { index -> SCNNode in
            let x: Float = Float(index % 3) * 0.22 - 0.22
            let y: Float = 0.08 - Float(index / 3) * 0.16
            let color: UInt32 = index == 5 ? 0xFFB020 : 0xD5DDE6
            return hinge(x, y, 0.04, in: toy.node, part(Clay.box(0.13, 0.11, 0.03, 0.01, color)))
        }
        let ring = hinge(0.22, -0.08, 0.08, in: toy.node, part(Clay.ring(0.115, 0.022, 0xF2503F)))
        return toy.shows { s in
            for (index, day) in days.enumerated() { Self.grow(day, Self.clamp(s.ink * 10 - Double(index))) }
            let beat: Double = 1 + 0.08 * sin(s.time * 6)
            Self.grow(ring, Self.clamp(s.ink * 4 - 3) * beat)
        }
    }

    private func bell() -> AvatarToy {
        let toy = AvatarToy()
        let cup = Clay.turnedOnLathe([SIMD2(0.001, 0.3), SIMD2(0.12, 0.28), SIMD2(0.2, 0.16), SIMD2(0.23, -0.05), SIMD2(0.29, -0.2), SIMD2(0.36, -0.28), SIMD2(0.34, -0.32), SIMD2(0.001, -0.3)], 0xFF6F4E, around: 24)
        let swing = hinge(0, 0, 0, in: toy.node, part(cup, Clay.ball(0.07, 0xD94A30, around: 10, down: 7).placed(0, 0.33)))
        let clapper = part(Clay.ball(0.1, 0x7A2A18))
        swing.addChildNode(clapper)
        let waves = part(Clay.ring(0.44, 0.03, 0xFFFFFF, arc: 0.8, around: 8).placed(0, 0, 0, turned: SIMD3(0, 0, -0.4)), Clay.ring(0.44, 0.03, 0xFFFFFF, arc: 0.8, around: 8).placed(0, 0, 0, turned: SIMD3(0, 0, .pi - 0.4)))
        toy.node.addChildNode(waves)
        return toy.shows { s in
            let rings = s.ring || s.busy
            let swung = rings ? 0.42 * sin(s.time * 9) : 0.07 * sin(s.time * 3)
            Self.turn(swing, z: swung)
            Self.put(clapper, -swung * 0.4, -0.34, 0)
            waves.isHidden = !rings || abs(swung) <= 0.2
        }
    }

    private func helper() -> AvatarToy {
        let toy = AvatarToy()
        let bands = [Float(-0.08), 0.1].map { Clay.ring(0.265, 0.045, 0x4A2713).placed($0 + 0.1, 0, 0, turned: SIMD3(0, .pi / 2, 0), scaled: SIMD3(repeating: $0 > 0 ? 0.86 : 1)) }
        let blush = [Float(-0.38), -0.12].map { Clay.ball(0.03, 0xFF9A86, around: 8, down: 6).placed($0, 0, 0.26) }
        let horns = [(Float(-0.32), Float(-0.05)), (-0.17, 0.04)].map { x, lean -> Clay in
            let tip: Float = x + lean
            let stalk = Clay.rope([SIMD3(x, 0.22, 0.1), SIMD3(tip, 0.38, 0.12)], 0.015, 0x4A2713, pieces: 2, around: 6)
            return Clay.joined([stalk, Clay.ball(0.034, 0x4A2713, around: 8, down: 6).placed(tip, 0.39, 0.12)])
        }
        let body = hinge(0, 0, 0, in: toy.node, part(
            Clay.ball(0.27, 0xFFC62E, squash: SIMD3(1.12, 0.95, 0.95), around: 18, down: 12), Clay.joined(bands),
            Clay.ball(0.21, 0xFFE9C4, around: 16, down: 11).placed(-0.24, 0.05, 0.09), Clay.joined(blush), Clay.joined(horns)
        ))
        let eyes = part(Clay.joined([Float(-0.33), -0.17].map { Clay.ball(0.035, 0x2A150A, around: 8, down: 6).placed($0, 0, 0.28) }))
        eyes.simdPosition = SIMD3(0, 0.08, 0)
        body.addChildNode(eyes)
        let wings = [Float(-1), 1].map { side -> (node: SCNNode, side: Double) in
            let lean: Float = -0.35 * side - 0.2
            let x: Float = 0.08 + side * 0.09
            let z: Float = side * 0.1 - 0.05
            let wing = part(Clay.ball(0.22, 0xE8F3FF, squash: SIMD3(0.55, 1, 0.16)).placed(0, 0, 0, turned: SIMD3(0, 0, lean)), of: glass, order: 8)
            wing.opacity = 0.85
            wing.simdPosition = SIMD3(x, 0.33, z)
            body.addChildNode(wing)
            return (node: wing, side: Double(side))
        }
        let badge = hinge(0, -0.3, 0.24, in: toy.node, part(Clay.box(0.3, 0.22, 0.04, 0.02, 0xFFFFFF)))
        let lines = [Float(0.045), -0.045].map { line(-0.1, $0, 0.03, 0.2, 0.04, 0x3F8CF0, in: badge) }
        return toy.shows { s in
            for wing in wings { Self.turn(wing.node, x: s.frozen ? 0 : 0.7 * sin(s.time * 40) * wing.side) }
            Self.put(body, 0, s.frozen ? 0 : 0.035 * sin(s.time * 7), 0)
            eyes.simdScale = SIMD3(1, s.frozen ? 0.25 : 1, 1)
            Self.write(lines, s.ink)
        }
    }

    private func board() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(
            Clay.box(0.76, 0.92, 0.08, 0.05, 0xB06A35), Clay.box(0.64, 0.76, 0.04, 0.012, 0xFFFFFF).placed(0, -0.04, 0.045), Clay.box(0.32, 0.13, 0.05, 0.05, 0x8FA3B5).placed(0, 0.42, 0.05)
        ))
        let bars = [(UInt32(0x35B56A), Float(0.2)), (0x3F8CF0, 0.36), (0xFFB020, 0.28)].enumerated().map { index, bar -> SCNNode in
            let x: Float = Float(index) * 0.19 - 0.19
            return hinge(x, -0.02, 0.07, in: toy.node, part(Clay.box(0.12, bar.1, 0.03, 0.02, bar.0).placed(0, bar.1 / 2)))
        }
        let lines = [(Float(-0.15), Float(0.48)), (-0.27, 0.32)].map { line(-0.24, $0, 0.05, $1, 0.055, 0xC3CBD6, in: toy.node) }
        return toy.shows { s in
            for (index, bar) in bars.enumerated() {
                let sway: Double = s.busy ? 0.7 + 0.3 * sin(s.time * 5 + Double(index)) : 1
                let tall: Double = Self.clamp(s.ink * 3 - Double(index)) * sway
                bar.isHidden = tall < 0.02
                bar.simdScale = SIMD3(1, Float(max(0.02, tall)), 1)
            }
            Self.write(lines, s.ink)
        }
    }

    private func blocks() -> AvatarToy {
        let toy = AvatarToy()
        let blocks = [(UInt32(0xF2594B), -0.24, -0.24), (0x3F8CF0, 0.24, -0.24), (0x35B56A, 0, 0.2)].map { color, x, y in
            let studs = [Float(-0.1), 0.1].map { Clay.ball(0.06, color, around: 10, down: 7).placed($0, 0.21, 0.15) }
            let node = part(Clay.box(0.42, 0.4, 0.06, 0.3, color), Clay.joined(studs))
            toy.node.addChildNode(node)
            return (node: node, x: x, y: y)
        }
        return toy.shows { s in
            for (index, block) in blocks.enumerated() {
                let i = Double(index)
                let v = Self.clamp(s.ink * 3 - i)
                let away = 1 - AvatarMotion.ease(v)
                Self.grow(block.node, Self.clamp(v * 3))
                Self.put(block.node, block.x + away * (i - 1) * 0.5, block.y + away * 0.9, 0)
                Self.turn(block.node, z: away * 1.2 + (s.busy ? 0.05 * sin(s.time * 7 + i) : 0))
            }
        }
    }

    private func coin() -> AvatarToy {
        let toy = AvatarToy()
        let curl = Clay.rope([SIMD3(0.14, 0.12, 0.09), SIMD3(0, 0.17, 0.09), SIMD3(-0.13, 0.08, 0.09), SIMD3(0, 0, 0.09), SIMD3(0.13, -0.08, 0.09), SIMD3(0, -0.17, 0.09), SIMD3(-0.14, -0.12, 0.09)], 0.035, 0xA85A00, pieces: 24)
        let mark = Clay.joined([curl, Clay.box(0.09, 0.4, 0.035, 0.02, 0xA85A00).placed(0, 0, 0.08)])
        let coin = part(
            Clay.disc(0.38, 0.09, 0xE08A00), Clay.disc(0.31, 0.02, 0xFFD23C).placed(0, 0, 0.055), Clay.disc(0.31, 0.02, 0xFFD23C).placed(0, 0, -0.055),
            mark, mark.placed(0, 0, 0, turned: SIMD3(0, .pi, 0)), of: metal
        )
        toy.node.addChildNode(coin)
        return toy.shows { Self.turn(coin, y: $0.ink * Double.pi * 6 + 0.25 * sin($0.time * 2)) }
    }

    private func laptop() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.box(1.04, 0.6, 0.07, 0.05, 0xAEB9C4).placed(0, -0.3, 0.16, turned: SIMD3(-1.15, 0, 0))))
        let lid = hinge(0, -0.24, -0.02, in: toy.node, part(Clay.box(0.98, 0.64, 0.06, 0.04, 0x8794A1).placed(0, 0.32), Clay.box(0.86, 0.52, 0.04, 0.012, 0x2B7FE0).placed(0, 0.32, 0.035)))
        let cloud = part(Clay.joined([(Float(-0.1), Float(0), Float(0.1)), (0.03, 0.045, 0.135), (0.16, 0, 0.09)].map { Clay.ball($2, 0xFFFFFF, squash: SIMD3(1, 1, 0.35), around: 12, down: 8).placed($0, $1) }))
        lid.addChildNode(cloud)
        let lines = [line(-0.3, 0.17, 0.05, 0.6, 0.05, 0xBFE0FF, in: lid)]
        return toy.shows { s in
            Self.turn(lid, x: 1.35 * (1 - max(s.open, 0.75)) - 0.1)
            Self.write(lines, s.busy ? (s.time * 0.8).truncatingRemainder(dividingBy: 1) : s.ink)
            Self.put(cloud, 0, 0.37 + 0.03 * sin(s.time * 4), 0.07)
        }
    }

    private func pinwheel() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.box(0.06, 0.66, 0.028, 0.05, 0xA86A3A).placed(0, -0.24, -0.06)))
        let sail = Clay.curve(.zero, SIMD2(0.02, 0.307), SIMD2(0.14, 0.447), SIMD2(0.36, 0.42), pieces: 7) + Clay.curve(SIMD2(0.36, 0.42), SIMD2(0.347, 0.207), SIMD2(0.227, 0.067), .zero, pieces: 7)
        let sails = [UInt32(0xF2594B), 0xFFFFFF, 0x3F8CF0, 0x35B56A].enumerated().map { index, color -> Clay in
            let round: Float = Float(index) * Float.pi / 2
            let blade = Clay.slab(sail, from: SIMD2(0.17, 0.24), depth: 0.03, color).placed(0, 0, 0, turned: SIMD3(0, 0.25, 0))
            return blade.placed(0, 0, 0, turned: SIMD3(0, 0, round))
        }
        let rotor = part(Clay.joined(sails), Clay.ball(0.07, 0xFFD23C).placed(0, 0, 0.05))
        rotor.simdPosition = SIMD3(0, 0.12, 0)
        toy.node.addChildNode(rotor)
        var turned = 0.0
        var last = 0.0
        return toy.shows { s in
            turned -= max(0, min(0.1, s.time - last)) * (s.frozen ? 0 : s.busy ? 11 : 3.2)
            last = s.time
            Self.turn(rotor, z: turned)
        }
    }

    private func bulb() -> AvatarToy {
        let toy = AvatarToy()
        let skin = AvatarScene.glaze(roughness: 0.12, coat: 1, coatRoughness: 0.05)
        let profile = [SIMD2<Float>(0.001, 0.36), SIMD2(0.16, 0.33), SIMD2(0.28, 0.2), SIMD2(0.3, 0.05), SIMD2(0.22, -0.1), SIMD2(0.14, -0.2), SIMD2(0.001, -0.2)]
        let glass = part(Clay.turnedOnLathe(profile, 0xFFFFFF, around: 24), of: skin)
        let cap = (0 ..< 3).map { index -> Clay in
            let radius: Float = 0.115 - Float(index) * 0.012
            let y: Float = -0.24 - Float(index) * 0.06
            return Clay.ring(radius, 0.035, 0x7D8B99, around: 16).placed(0, y, 0, turned: SIMD3(Float.pi / 2, 0, 0))
        }
        let wire = Clay.rope([SIMD3(-0.07, -0.16, 0.16), SIMD3(-0.09, 0.04, 0.26), SIMD3(0, 0.12, 0.28), SIMD3(0.09, 0.04, 0.26), SIMD3(0.07, -0.16, 0.16)], 0.02, 0xE07A00)
        toy.node.addChildNode(glass)
        toy.node.addChildNode(part(Clay.joined(cap), Clay.ball(0.07, 0x4E5A66).placed(0, -0.4), wire))
        let rays = (0 ..< 7).map { index -> SCNNode in
            let angle: Float = Float(index) / 6 * (Float.pi + 0.7) - 0.35
            let x: Float = cos(angle) * 0.46
            let y: Float = sin(angle) * 0.46 + 0.07
            let ray = Clay.box(0.055, 0.14, 0.025, 0.03, 0xFFFFFF).placed(0, 0, 0, turned: SIMD3(0, 0, angle - Float.pi / 2))
            return hinge(x, y, 0, in: toy.node, part(ray))
        }
        skin.emission.contents = AvatarRGB(0xFFD21C).cg()
        var wasFrozen: Bool?
        return toy.shows { s in
            let lit = s.frozen ? 0 : s.busy ? 0.55 + 0.45 * sin(s.time * 8) : max(0.12, s.open * s.ink)
            if wasFrozen != s.frozen {
                wasFrozen = s.frozen
                skin.diffuse.contents = AvatarRGB(s.frozen ? 0xB9C0C6 : 0xFFF3A8).cg()
            }
            skin.emission.intensity = 0.05 + 0.75 * lit
            for (index, ray) in rays.enumerated() { Self.grow(ray, Self.clamp(lit * 1.8 - 0.5) * (0.85 + 0.2 * sin(s.time * 6 + Double(index)))) }
        }
    }

    private func scroll() -> AvatarToy {
        let toy = AvatarToy()
        let page = part(Clay.box(0.66, 1, 0.02, 0.02, 0xFFE9BD))
        toy.node.addChildNode(page)
        let caps = [Float(-1), 1].map { Clay.ball(0.075, 0xC0392B, around: 10, down: 7).placed($0 * 0.42, 0) }
        let rod = Clay.joined([Clay.rod(top: 0.075, bottom: 0.075, 0.78, 0xF0C987).placed(0, 0, 0, turned: SIMD3(0, 0, .pi / 2)), Clay.joined(caps)])
        let rods = [1.0, -1].map { side in
            let node = part(rod)
            toy.node.addChildNode(node)
            return (node: node, side: side)
        }
        let writing = hinge(0, 0, 0, in: toy.node)
        let lines = [Float(0.17), 0.05, -0.07].enumerated().map { line(-0.23, $1, 0.025, $0 == 2 ? 0.28 : 0.46, 0.05, 0xB98A4A, in: writing) }
        let seal = hinge(0.18, -0.19, 0.04, in: writing, part(Clay.disc(0.085, 0.04, 0xE0402F)))
        return toy.shows { s in
            let tall = 0.22 + 0.56 * s.open
            page.simdScale = SIMD3(1, Float(tall), 1)
            for rod in rods { Self.put(rod.node, 0, rod.side * (tall / 2 + 0.03), 0) }
            writing.isHidden = s.open <= 0.7
            Self.write(lines, s.ink)
            Self.grow(seal, Self.clamp(s.ink * 4 - 3))
        }
    }

    private func toggle() -> AvatarToy {
        let toy = AvatarToy()
        let switches = [(Float(0.21), AvatarRGB(0x34C759)), (-0.21, AvatarRGB(0x3F8CF0))].map { y, color in
            let skin = AvatarScene.glaze(roughness: 0.42, coat: 0.45, coatRoughness: 0.3)
            skin.emission.intensity = 0.12
            let knob = part(Clay.ball(0.14, 0xFFFFFF, squash: SIMD3(1, 1, 0.6), around: 16, down: 11))
            _ = hinge(0, y, 0, in: toy.node, part(Clay.box(0.72, 0.34, 0.16, 0.08, 0xFFFFFF), of: skin), knob)
            return (skin: skin, knob: knob, color: color)
        }
        var painted: [Double] = [-1, -1]
        return toy.shows { s in
            for (index, one) in switches.enumerated() {
                let on = AvatarMotion.ease(index == 0 ? s.ink * 2 : 1 - s.ink * 2 + 0.6)
                Self.put(one.knob, -0.18 + 0.36 * on, 0, 0.1)
                guard abs(painted[index] - on) > 0.02 else { continue }
                painted[index] = on
                let color = AvatarRGB(0xC4CCD4).mixed(with: one.color, on).cg()
                one.skin.diffuse.contents = color
                one.skin.emission.contents = color
            }
        }
    }

    private func mobile() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(
            Clay.box(0.54, 0.96, 0.12, 0.06, 0x26323E), Clay.box(0.46, 0.84, 0.08, 0.012, 0x5CC3FF).placed(0, 0, 0.045), Clay.box(0.16, 0.045, 0.02, 0.012, 0x26323E).placed(0, 0.36, 0.06)
        ))
        let apps = [UInt32(0xFF6A5C), 0xFFC63A, 0x57D163, 0xFFFFFF, 0xB468E6, 0xFF9A3C].enumerated().map { index, color -> SCNNode in
            let x: Float = index % 2 == 0 ? -0.1 : 0.1
            let y: Float = 0.2 - Float(index / 2) * 0.2
            return hinge(x, y, 0.065, in: toy.node, part(Clay.box(0.15, 0.15, 0.045, 0.02, color)))
        }
        return toy.shows { s in
            for (index, app) in apps.enumerated() {
                let swell: Double = if let taps = s.taps {
                    taps.index * 5 % apps.count == index ? 1 + 0.4 * taps.press : 1
                } else {
                    s.busy ? 1 + 0.22 * max(0, sin(s.time * 6 - Double(index))) : 1
                }
                Self.grow(app, Self.clamp(s.ink * 7 - Double(index)) * swell)
            }
        }
    }

    private func jigsaw() -> AvatarToy {
        let toy = AvatarToy()
        let left = part(Clay.box(0.44, 0.5, 0.07, 0.12, 0x8A5CF0), Clay.disc(0.095, 0.02, 0x5A2FA0).placed(0.17, 0, 0.07), Clay.disc(0.1, 0.12, 0x8A5CF0).placed(0, 0.29))
        let right = part(Clay.box(0.44, 0.5, 0.07, 0.12, 0xFF8A3C), Clay.disc(0.11, 0.12, 0xFF8A3C).placed(-0.26, 0), Clay.disc(0.1, 0.12, 0xFF8A3C).placed(0, 0.29))
        toy.node.addChildNode(left)
        toy.node.addChildNode(right)
        return toy.shows { s in
            let gap = s.busy ? max(0, sin(s.time * 4.5)) : 1 - s.ink
            Self.put(left, -0.24 - 0.12 * gap, 0, 0)
            Self.put(right, 0.24 + 0.12 * gap, 0, 0.02)
            Self.turn(right, z: -0.22 * gap)
        }
    }

    private func watch() -> AvatarToy {
        let toy = AvatarToy()
        let straps = [Float(1), -1].map { Clay.box(0.36, 0.34, 0.09, 0.05, 0xFF7A4D).placed(0, $0 * 0.42, -0.02) }
        let pulse = Clay.rope([SIMD3(-0.24, 0, 0.09), SIMD3(-0.12, 0, 0.09), SIMD3(-0.06, 0.16, 0.09), SIMD3(0.03, -0.17, 0.09), SIMD3(0.09, 0.03, 0.09), SIMD3(0.24, 0, 0.09)], 0.026, 0x5EF08A, pieces: 25)
        toy.node.addChildNode(part(Clay.joined(straps), Clay.box(0.66, 0.74, 0.17, 0.1, 0x1F2A36), Clay.box(0.09, 0.14, 0.03, 0.05, 0x8FA3B5).placed(0.36, 0.08), pulse))
        let dot = part(Clay.ball(0.05, 0xFFFFFF, around: 10, down: 7))
        toy.node.addChildNode(dot)
        let love = hinge(-0.17, 0.23, 0.08, in: toy.node, part(Clay.heart(0.07, 0.02, 0xFF5D6C)))
        return toy.shows { s in
            let q = (s.time * 0.8).truncatingRemainder(dividingBy: 1)
            Self.put(dot, -0.24 + 0.48 * q, 0.13 * sin(q * 19) * sin(q * Double.pi), 0.12)
            Self.grow(love, 1 + 0.25 * max(0, sin(s.time * 7)))
        }
    }

    private func toolbox() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.box(0.94, 0.42, 0.06, 0.34, 0xE8443A).placed(0, -0.14), Clay.box(0.16, 0.12, 0.03, 0.03, 0xFFD23C).placed(0, 0, 0.2)))
        let lid = hinge(0, 0.08, -0.35, in: toy.node, part(Clay.box(0.96, 0.16, 0.05, 0.36, 0xFF6A5C).placed(0, 0.08, 0.18), Clay.ring(0.16, 0.035, 0x3A4652, arc: .pi, around: 12).placed(0, 0.16, 0.18)))
        let tools = [(UInt32(0x8FA3B5), -0.2, Float(0.12)), (0xFFD23C, 0.02, -0.06), (0x3F8CF0, 0.22, -0.2)].map { color, x, lean in
            let tool = part(Clay.joined([Clay.box(0.09, 0.36, 0.035, 0.05, color), Clay.ball(0.08, color, around: 10, down: 7).placed(0, 0.2)]).placed(0, 0, 0, turned: SIMD3(0, 0, lean)))
            toy.node.addChildNode(tool)
            return (node: tool, x: x)
        }
        return toy.shows { s in
            Self.turn(lid, x: -1.25 * s.open)
            for (index, tool) in tools.enumerated() {
                let bob: Double = 0.34 + 0.05 * sin(s.time * 6 + Double(index) * 2)
                Self.put(tool.node, tool.x, bob * s.open - 0.1, -0.02)
                tool.node.isHidden = s.open <= 0.05
            }
        }
    }

    private func crate() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.box(0.86, 0.54, 0.04, 0.44, 0xC98B4E).placed(0, -0.12), Clay.box(0.14, 0.54, 0.01, 0.01, 0xF0D3A2).placed(0, -0.12, 0.25)))
        let print = [(Float(0.12), Float(0.3), UInt32(0x3F8CF0)), (0.01, 0.3, 0xC3CBD6), (-0.1, 0.2, 0xC3CBD6)].map { Clay.box($1, 0.05, 0.02, 0.01, $2).placed(0, $0, 0.02) }
        let sheet = part(Clay.box(0.44, 0.5, 0.04, 0.02, 0xFFFFFF), Clay.joined(print))
        toy.node.addChildNode(sheet)
        let flaps = [Float(-1), 1].map { side -> (node: SCNNode, side: Double) in
            let flap = Clay.box(0.42, 0.4, 0.03, 0.03, 0xDDA566).placed(side * -0.21, 0, 0, turned: SIMD3(Float.pi / 2, 0, 0))
            return (hinge(side * 0.43, 0.17, 0, in: toy.node, part(flap)), Double(side))
        }
        return toy.shows { s in
            for flap in flaps { Self.turn(flap.node, z: -flap.side * 2.1 * s.open) }
            Self.put(sheet, 0, -0.1 + 0.46 * s.open, 0)
        }
    }

    private func mirror() -> AvatarToy {
        let toy = AvatarToy()
        let holder = hinge(0, 0.1, 0, in: toy.node, part(
            Clay.ring(0.31, 0.055, 0xFF8FB0).placed(0, 0, 0, scaled: SIMD3(1, 1.12, 1)), Clay.disc(0.3, 0.02, 0xC9ECFF).placed(0, 0, 0, scaled: SIMD3(1, 1.12, 1)),
            Clay.box(0.12, 0.4, 0.055, 0.07, 0xF26D94).placed(0, -0.53), of: glossy
        ))
        let shine = part(Clay.box(0.05, 0.34, 0.024, 0.01, 0xFFFFFF).placed(0, 0, 0, turned: SIMD3(0, 0, -0.4)))
        let arrow = part(Clay.ring(0.15, 0.03, 0x2F86D6, arc: 4.6, around: 18), Clay.slab([SIMD2(-0.09, 0), SIMD2(0.09, 0), SIMD2(0, 0.13)], depth: 0.03, 0x2F86D6).placed(0.15, -0.02))
        arrow.simdPosition = SIMD3(0, 0, 0.04)
        holder.addChildNode(shine)
        holder.addChildNode(arrow)
        return toy.shows { s in
            Self.put(shine, -0.22 + 0.44 * (s.time * 0.7).truncatingRemainder(dividingBy: 1), 0, 0.03)
            Self.turn(arrow, z: s.ink * 6.28 + 0.2 * sin(s.time * 3))
        }
    }

    private func note() -> AvatarToy {
        let toy = AvatarToy()
        let holder = hinge(0, 0, 0, in: toy.node, part(
            Clay.box(0.74, 0.7, 0.03, 0.025, 0xFF9CCF), Clay.slab([SIMD2(0.13, -0.35), SIMD2(0.37, -0.35), SIMD2(0.37, -0.11)], depth: 0.012, 0xE572AD).placed(0, 0, 0.03),
            Clay.ball(0.075, 0x3F8CF0).placed(0, 0.3, 0.1), Clay.box(0.03, 0.1, 0.012, 0.02, 0x5A6672).placed(0, 0.26, 0.05)
        ))
        holder.turn(SIMD3(0, 0, -0.06))
        let lines = [(Float(0.12), Float(0.5)), (0, 0.5), (-0.12, 0.3)].map { line(-0.26, $0, 0.025, $1, 0.055, 0xA83A78, in: holder) }
        return toy.shows { Self.write(lines, $0.ink) }
    }

    private func flask() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.turnedOnLathe([SIMD2(0.001, -0.06), SIMD2(0.2, -0.06), SIMD2(0.33, -0.28), SIMD2(0.31, -0.33), SIMD2(0.001, -0.33)], 0xA34DF0)))
        let fizz = (0 ..< 4).map { index in
            let radius: Float = 0.045 + 0.012 * Float(index % 2)
            let drop = part(Clay.ball(radius, 0xE3B8FF, around: 10, down: 7))
            toy.node.addChildNode(drop)
            return drop
        }
        let profile = [SIMD2<Float>(0.15, 0.37), SIMD2(0.1, 0.34), SIMD2(0.12, 0.12), SIMD2(0.37, -0.29), SIMD2(0.33, -0.36), SIMD2(0.001, -0.36)]
        let glass = part(Clay.turnedOnLathe(profile, 0xDFF4FF, around: 24), of: glass, order: 8)
        glass.opacity = 0.42
        toy.node.addChildNode(glass)
        return toy.shows { s in
            for (index, drop) in fizz.enumerated() {
                let q = (s.time * 0.7 + Double(index) / 4).truncatingRemainder(dividingBy: 1)
                Self.put(drop, 0.08 * sin(Double(index) * 2.4 + q * 5), -0.12 + 0.72 * q * (0.4 + 0.6 * s.open), 0.05)
                Self.grow(drop, min(1, (1 - q) * 3))
            }
        }
    }

    private func medal() -> AvatarToy {
        let toy = AvatarToy()
        let tail: Clay.Outline = [SIMD2(-0.1, 0), SIMD2(0.1, 0), SIMD2(0.1, -0.44), SIMD2(0, -0.35), SIMD2(-0.1, -0.44)]
        let tails = [Float(-1), 1].map { Clay.slab(tail, from: SIMD2(0, -0.2), depth: 0.03, 0x2F76E0).placed($0 * 0.12, -0.12, -0.04, turned: SIMD3(0, 0, $0 * 0.24)) }
        toy.node.addChildNode(part(Clay.joined(tails)))
        let star = (0 ..< 28).map { index -> SIMD2<Float> in
            let angle = Float(index) / 28 * 2 * .pi
            return SIMD2(cos(angle), sin(angle)) * (index % 2 == 0 ? 0.37 : 0.31)
        }
        let badge = hinge(0, 0.1, 0, in: toy.node, part(Clay.slab(star, from: .zero, depth: 0.06, 0x4B95F5), Clay.disc(0.23, 0.03, 0xFFFFFF).placed(0, 0, 0.05)))
        let tick = hinge(0, 0.1, 0.11, in: toy.node, part(Clay.tick(0.24, 0x35B56A)))
        return toy.shows { s in
            Self.grow(tick, Self.clamp(s.ink * 2 - 0.8))
            Self.turn(badge, z: 0.2 * sin(s.time * 1.6))
        }
    }

    private func key() -> AvatarToy {
        let toy = AvatarToy()
        let key = part(
            Clay.ring(0.18, 0.07, 0x14A5A0), Clay.box(0.13, 0.56, 0.05, 0.09, 0x14A5A0).placed(0, -0.42),
            Clay.box(0.2, 0.1, 0.03, 0.09, 0x14A5A0).placed(0.12, -0.6), Clay.box(0.16, 0.1, 0.03, 0.09, 0x14A5A0).placed(0.1, -0.44)
        )
        key.simdPosition = SIMD3(0, 0.26, 0)
        toy.node.addChildNode(key)
        return toy.shows { Self.turn(key, y: $0.busy ? 1.1 * sin($0.time * 5) : 0) }
    }

    private func safe() -> AvatarToy {
        let toy = AvatarToy()
        toy.node.addChildNode(part(Clay.box(0.86, 0.8, 0.08, 0.3, 0x5B6F86), Clay.box(0.68, 0.62, 0.05, 0.01, 0x25323F).placed(0, 0, 0.17), Clay.ball(0.14, 0xFFD23C).placed(0, -0.08, 0.2)))
        let door = hinge(-0.37, 0, 0.2, in: toy.node, part(Clay.box(0.74, 0.68, 0.06, 0.05, 0x7C93AD).placed(0.37, 0)))
        let spokes = (0 ..< 3).map { index -> Clay in
            let round: Float = Float(index) * Float.pi / 3
            return Clay.box(0.05, 0.36, 0.022, 0.03, 0xFF6A5C).placed(0, 0, 0.03, turned: SIMD3(0, 0, round))
        }
        let dial = hinge(0.37, 0, 0.07, in: door, part(Clay.disc(0.15, 0.05, 0xDFE7EE), Clay.joined(spokes)))
        return toy.shows { s in
            Self.turn(dial, z: -s.ink * 7)
            Self.turn(door, y: -1.9 * s.open)
        }
    }

    private func pollen() -> AvatarToy {
        let toy = AvatarToy()
        var fur = Clay()
        fur.fur(SIMD3(repeating: 0.27), around: 20, down: 12, .init(layers: AvatarFurMask.layers, length: 0.1, sag: 0, combs: 1)) { _ in AvatarCourierLook.pollenFluff }
        toy.node.addChildNode(part(Clay.ball(0.27, 0xFFB21C, around: 20, down: 14), of: plush))
        toy.node.addChildNode(part(fur, of: fluff, order: 7))
        return toy
    }

    func lens() -> SCNNode {
        let grip = Clay.box(0.1, 0.34, 0.045, 0.07, 0x7A3F1A).placed(0.26, -0.3, 0, turned: SIMD3(0, 0, 0.72))
        let node = part(Clay.ring(0.235, 0.05, 0xFFFFFF, around: 28), grip)
        let pane = part(Clay.disc(0.215, 0.012, 0xD6F1FF), of: glass, order: 8)
        pane.opacity = 0.38
        node.addChildNode(pane)
        return node
    }

    func pen() -> SCNNode {
        let pen = Clay.joined([Clay.rod(top: 0.062, bottom: 0.062, 0.44, 0xFF5D6C).placed(0, 0.36), Clay.rod(top: 0.062, bottom: 0.012, 0.14, 0xFFE0AC).placed(0, 0.07), Clay.ball(0.066, 0xFFFFFF).placed(0, 0.59)])
        return part(pen.placed(0, 0, 0, turned: SIMD3(0.35, 0, -0.62)))
    }

    func stamp() -> SCNNode {
        part(Clay.disc(0.2, 0.05, 0x28B463), Clay.tick(0.24, 0xFFFFFF).placed(0, 0, 0.055))
    }

    func back() -> SCNNode {
        part(Clay.ring(0.56, 0.05, 0xFFFFFF, arc: 4.9, around: 28), Clay.slab([SIMD2(-0.14, 0), SIMD2(0.14, 0), SIMD2(0, 0.2)], depth: 0.05, 0xFFFFFF).placed(0.56, 0, 0, turned: SIMD3(0, 0, .pi)))
    }

    func gust(_ index: Int) -> SCNNode {
        let y = 0.16 * Float(1 - index)
        return part(Clay.rope([SIMD3(0, y, 0), SIMD3(0.3, y + 0.05, 0), SIMD3(0.62, y - 0.02, 0), SIMD3(0.86, y + 0.05, 0)], 0.024, 0xFFFFFF))
    }

    func sparks() -> SCNNode {
        part(Clay.joined((0 ..< 10).map { index in
            let i = Float(index)
            let angle = i / 10 * 2 * .pi + 0.3
            let far = 0.8 + 0.4 * abs(sin(i * 5.3))
            let size: Float = 0.03 + 0.025 * abs(sin(i * 2.7))
            let color: UInt32 = index % 2 == 1 ? 0xFFFFFF : 0xFFD23C
            let grain = Clay.ball(size * Float(AvatarErrand.smallGrowth), color, around: 8, down: 6)
            return grain.placed(cos(angle) * far * 0.85, sin(angle) * far * 0.75)
        }))
    }
}
#endif
