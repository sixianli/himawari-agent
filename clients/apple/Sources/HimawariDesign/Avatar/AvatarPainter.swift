import CoreGraphics
import Foundation

struct AvatarRGB: Sendable, Equatable {
    let red: Double
    let green: Double
    let blue: Double

    init(_ hex: UInt32) {
        red = Double((hex >> 16) & 0xFF) / 255
        green = Double((hex >> 8) & 0xFF) / 255
        blue = Double(hex & 0xFF) / 255
    }

    func cg(_ alpha: Double = 1) -> CGColor {
        CGColor(srgbRed: red, green: green, blue: blue, alpha: alpha)
    }

    func scaled(_ factor: Double) -> AvatarRGB {
        AvatarRGB(red: red * factor, green: green * factor, blue: blue * factor)
    }

    func mixed(with other: AvatarRGB, _ amount: Double) -> AvatarRGB {
        AvatarRGB(red: red + (other.red - red) * amount, green: green + (other.green - green) * amount, blue: blue + (other.blue - blue) * amount)
    }

    private init(red: Double, green: Double, blue: Double) {
        self.red = red
        self.green = green
        self.blue = blue
    }
}

enum AvatarLook {
    static let closedEye = AvatarRGB(0x3A1804)
    static let brow = AvatarRGB(0x241004)
    static let cheek = AvatarRGB(0xFF4A14)
    static let mouth = AvatarRGB(0x4A1004)
    static let mouthInside = AvatarRGB(0xA02A1C)
    static let mouthDeep = AvatarRGB(0x3E0F0A)
    static let lip = AvatarRGB(0xFFAA96)
    static let dent = AvatarRGB(0xAA3E00)
    static let dentEdge = AvatarRGB(0xC85A00)
    static let tongue = AvatarRGB(0xFF94A0)
    static let tongueTip = AvatarRGB(0xFF8F8C)
    static let skinGlow = AvatarRGB(0xFF9200)
    static let paper = AvatarRGB(0xFFFFFF)
    static let outline = AvatarRGB(0x542E0C)
    static let outlineAlpha = 0.95
    static let drop = AvatarRGB(0x3C1E08)
    static let dropAlpha = 0.45
    static let ripple = AvatarRGB(0xF59E00)

    static func halo(for mood: AvatarMood) -> AvatarRGB? {
        switch mood {
        case .listening: AvatarRGB(0xFFB21E)
        case .preparing: AvatarRGB(0xFFBE3C)
        case .thinking: AvatarRGB(0xFFC85A)
        case .working: AvatarRGB(0xFFA814)
        case .answering: AvatarRGB(0xFFB428)
        case .waiting: AvatarRGB(0xFF9F2A)
        case .failed: AvatarRGB(0x7FA8FF)
        case .stopped: AvatarRGB(0xFFD27A)
        case .offline: AvatarRGB(0x9FB6FF)
        case .idle, .finished: nil
        }
    }
}

enum AvatarPainter {
    static func context(width: Int, height: Int) -> CGContext? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    }

    static func context(side: Int, flipped: Bool = true) -> CGContext? {
        guard let context = context(width: side, height: side) else { return nil }
        if flipped {
            context.translateBy(x: 0, y: CGFloat(side))
            context.scaleBy(x: 1, y: -1)
        }
        context.setLineCap(.round)
        context.setLineJoin(.round)
        return context
    }

    private static func makeGradient(_ stops: [(AvatarRGB, Double, CGFloat)]) -> CGGradient? {
        CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: stops.map { $0.0.cg($0.1) } as CFArray, locations: stops.map(\.2))
    }

    private static func circle(_ x: Double, _ y: Double, _ r: Double) -> CGPath {
        CGPath(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2), transform: nil)
    }

    static func face(_ features: AvatarFeatures, side: Int) -> CGImage? {
        guard let context = context(side: side) else { return nil }
        let s = Double(side)
        let k = s / 2
        let head = AvatarFlower.size
        let px: (Double) -> CGFloat = { CGFloat(($0 / head.x + 1) / 2 * s) }
        let py: (Double) -> CGFloat = { CGFloat((1 - ($0 / head.y + 1) / 2) * s) }
        cheeks(features.blush, in: context, k: k, x: px, y: py)
        shutEyes(features, in: context, k: k, x: px, y: py)
        brows(features, in: context, k: k, x: px, y: py)
        mouth(features, in: context, k: k, x: px, y: py)
        return context.makeImage()
    }

    private static func glow(_ center: CGPoint, _ radius: Double, _ stops: [(AvatarRGB, Double, CGFloat)], in context: CGContext) {
        guard let gradient = makeGradient(stops) else { return }
        context.drawRadialGradient(gradient, startCenter: center, startRadius: 0, endCenter: center, endRadius: CGFloat(radius), options: [])
    }

    private static func brush(_ pieces: Int, in context: CGContext, width: (Double) -> Double, point: (Double) -> CGPoint) {
        for piece in 0 ..< pieces {
            let from = Double(piece) / Double(pieces)
            context.setLineWidth(CGFloat(width(from)))
            context.move(to: point(from))
            context.addLine(to: point(Double(piece + 1) / Double(pieces)))
            context.strokePath()
        }
    }

    private static func cheeks(_ blush: Double, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        guard blush > 0.02 else { return }
        context.saveGState()
        context.setAlpha(CGFloat(min(1, 0.1 + blush * 0.6)))
        for direction in [-1.0, 1.0] {
            glow(CGPoint(x: x(direction * 0.7), y: y(-0.17)), 0.12 * k, [(AvatarLook.cheek, 1, 0), (AvatarLook.cheek, 0, 1)], in: context)
        }
        context.restoreGState()
    }

    private static func shutEyes(_ f: AvatarFeatures, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        for (side, shut) in [(-1.0, f.shutLeft), (1.0, f.shutRight)] where shut >= 0.02 {
            let cx = Double(x(side * AvatarEye.spot.x))
            let cy = Double(y(AvatarEye.spot.y - 0.04))
            let half = 0.2 * k
            let rise = (f.sleeps ? -0.1 : 0.17) * k
            context.saveGState()
            context.setAlpha(CGFloat(shut))
            context.beginTransparencyLayer(auxiliaryInfo: nil)
            context.setStrokeColor(AvatarLook.closedEye.cg())
            brush(18, in: context, width: { (0.022 + 0.03 * sin(Double.pi * ($0 + 0.5 / 18))) * k }, point: { q in
                let across = q * 2 - 1
                return CGPoint(x: cx + across * half, y: cy + rise * 0.45 - rise * (1 - across * across))
            })
            context.endTransparencyLayer()
            context.restoreGState()
        }
    }

    private static func brows(_ f: AvatarFeatures, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        let happy = max(0, f.smile) * (1 - max(0, f.browTilt))
        let worry = f.browTilt
        context.saveGState()
        context.setStrokeColor(AvatarLook.brow.cg())
        for sign in [-1.0, 1.0] {
            let raise = sign < 0 ? f.browLeft : f.browRight
            let cx = Double(x(sign * 0.5 + f.browShift))
            let cy = Double(y(0.76 + raise * 0.9))
            let w = 0.15 * k * (1 + 0.06 * happy)
            let arch = (0.05 + 0.01 * happy + 0.02 * f.browUp - 0.03 * max(0, worry) - 0.02 * f.browA) * k
            let inner = (x: cx - sign * w, y: cy - worry * 0.075 * k + f.browA * 0.02 * k)
            let outer = (x: cx + sign * w * 0.95, y: cy + worry * 0.035 * k + 0.1 * k)
            let mid = (x: cx + sign * 0.01 * k, y: inner.y - arch * 1.5)
            brush(16, in: context, width: { (0.086 - 0.06 * pow($0, 1.6)) * min(1, 0.7 + $0 * 2) * k }, point: { q in
                let (a, b, c) = ((1 - q) * (1 - q), 2 * (1 - q) * q, q * q)
                return CGPoint(x: a * inner.x + b * mid.x + c * outer.x, y: a * inner.y + b * mid.y + c * outer.y)
            })
        }
        context.restoreGState()
    }

    private static func mouth(_ f: AvatarFeatures, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        let open = max(0, f.open)
        let wide = max(0.45, f.wide)
        let smile = f.smile
        let grin = max(0, smile)
        let round = min(1, max(0, f.round))
        let mx = Double(x(f.side * 0.09))
        let my = Double(y(-0.3))
        let halfW = 0.48 * k * (0.55 + 0.45 * wide) * (1 - 0.62 * round) * (1 - 0.42 * min(1, open * 1.6))
        let lift = smile * 0.03 * k
        let left = (x: mx - halfW, y: my - lift + f.side * 0.03 * k)
        let right = (x: mx + halfW, y: my - lift - f.side * 0.03 * k)
        if smile > 0.3 {
            for corner in [left, right] {
                glow(CGPoint(x: corner.x, y: corner.y), 0.12 * k, [(AvatarLook.dent, 0.6 * min(1, smile), 0), (AvatarLook.dentEdge, 0, 1)], in: context)
            }
        }
        context.setStrokeColor(AvatarLook.mouth.cg())
        if open < 0.06 {
            context.setLineWidth(CGFloat(0.03 * k))
            let depth = (0.015 + grin * 0.155 - max(0, -smile) * 0.16) * k
            context.move(to: CGPoint(x: left.x, y: left.y))
            context.addCurve(
                to: CGPoint(x: right.x, y: right.y),
                control1: CGPoint(x: left.x + halfW * 0.42, y: left.y + depth * 1.75),
                control2: CGPoint(x: right.x - halfW * 0.42, y: right.y + depth * 1.75)
            )
            context.strokePath()
            guard f.poke > 0.05 else { return }
            let tip = CGRect(x: -0.055 * k, y: -0.065 * k * f.poke, width: 0.11 * k, height: 0.13 * k * f.poke)
            context.saveGState()
            context.translateBy(x: right.x - 0.06 * k, y: right.y + 0.045 * k * f.poke)
            context.rotate(by: -0.4)
            context.setFillColor(AvatarLook.tongueTip.cg())
            context.fillEllipse(in: tip)
            context.setLineWidth(CGFloat(0.025 * k))
            context.strokeEllipse(in: tip)
            context.restoreGState()
            return
        }
        let h = (open * 0.42 + 0.1 * grin) * k * (1 + 0.25 * grin)
        let n = 24
        var top: [CGPoint] = []
        var bottom: [CGPoint] = []
        for i in 0 ... n {
            let s = Double(i) / Double(n)
            let across = left.x + (right.x - left.x) * s
            let base = left.y + (right.y - left.y) * s
            let arch = max(0, sin(Double.pi * s))
            let topY = base + arch * 0.025 * k * smile - pow(arch, 0.55) * h * 0.5 * round
            let bottomY = base + pow(arch, 0.85 - 0.3 * round) * h * (1 - 0.2 * round) - arch * max(0, -smile) * 0.02 * k
            top.append(CGPoint(x: across, y: topY))
            bottom.append(CGPoint(x: across, y: max(bottomY, topY + 0.004 * k)))
        }
        let low = Double(bottom[n / 2].y)
        let shape = CGMutablePath()
        shape.addLines(between: top + bottom.reversed())
        shape.closeSubpath()
        context.saveGState()
        context.addPath(shape)
        context.clip()
        if let inside = makeGradient([(AvatarLook.mouthDeep, 1, 0), (AvatarLook.mouthInside, 1, 1)]) {
            context.drawLinearGradient(inside, start: CGPoint(x: 0, y: top[n / 2].y), end: CGPoint(x: 0, y: low), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
        if f.tongue > 0.04 {
            let rx = halfW * 0.62
            let ry = max(0.02 * k, h * 0.5 * f.tongue)
            context.setFillColor(AvatarLook.tongue.cg())
            context.fillEllipse(in: CGRect(x: mx + f.side * 0.04 * k - rx, y: low + 0.01 * k - ry, width: rx * 2, height: ry * 2))
        }
        context.restoreGState()
        context.addPath(shape)
        context.setLineWidth(CGFloat(0.026 * k))
        context.strokePath()
        let lip = CGPoint(x: mx, y: low + 0.035 * k)
        context.saveGState()
        context.addEllipse(in: CGRect(x: lip.x - halfW * 0.6, y: lip.y - 0.03 * k, width: halfW * 1.2, height: 0.06 * k))
        context.clip()
        glow(lip, halfW * 0.6, [(AvatarLook.lip, 0.45, 0), (AvatarLook.lip, 0, 1)], in: context)
        context.restoreGState()
    }

    static func symbol(for mood: AvatarMood, time t: Double, moodTime st: Double, side: Int) -> CGImage? {
        guard mood.showsSymbol, let glyph = context(side: side) else { return nil }
        let unit = CGFloat(side) / 256
        glyph.scaleBy(x: unit, y: unit)
        let pop = CGFloat(0.5 + 0.5 * AvatarMotion.ease(min(1, st * 2.5)))
        glyph.translateBy(x: 128, y: 128)
        glyph.scaleBy(x: pop, y: pop)
        glyph.translateBy(x: -128, y: -128)
        AvatarGlyph(context: glyph, time: t, moodTime: st).draw(mood)
        guard let drawn = glyph.makeImage() else { return nil }
        return outlined(drawn, side: side, unit: unit)
    }

    private static func outlined(_ glyph: CGImage, side: Int, unit: CGFloat) -> CGImage? {
        let rect = CGRect(x: 0, y: 0, width: side, height: side)
        guard let ring = context(side: side, flipped: false) else { return nil }
        ring.setShadow(offset: .zero, blur: 6 * unit, color: AvatarLook.outline.cg(AvatarLook.outlineAlpha))
        ring.draw(glyph, in: rect)
        guard let ringed = ring.makeImage(), let shaded = context(side: side, flipped: false) else { return nil }
        shaded.setShadow(offset: CGSize(width: 0, height: -4 * unit), blur: 20 * unit, color: AvatarLook.drop.cg(AvatarLook.dropAlpha))
        shaded.draw(ringed, in: rect)
        return shaded.makeImage()
    }

    static func eye(side: Int) -> CGImage? {
        guard let context = context(side: side) else { return nil }
        let unit = CGFloat(side) / 512
        context.scaleBy(x: unit, y: unit)
        context.setFillColor(AvatarLook.paper.cg())
        context.fill(CGRect(x: 0, y: 0, width: 512, height: 512))
        context.translateBy(x: 256, y: 256)
        context.scaleBy(x: 1, y: 0.86)
        let r = 198.0
        let haze = AvatarRGB(0x143264)
        let rim = AvatarRGB(0x0B1238)
        if let halo = makeGradient([(haze, 0.5, 0), (haze, 0, 1)]) {
            context.drawRadialGradient(halo, startCenter: .zero, startRadius: CGFloat(r - 6), endCenter: .zero, endRadius: CGFloat(r + 16), options: [.drawsBeforeStartLocation])
        }
        context.setFillColor(rim.cg())
        context.addPath(circle(0, 0, r))
        context.fillPath()
        context.saveGState()
        context.addPath(circle(0, 0, r - 15))
        context.clip()
        if let body = makeGradient([(rim, 1, 0), (AvatarRGB(0x103A9C), 1, 0.42), (AvatarRGB(0x22B0FF), 1, 0.85)]) {
            context.drawLinearGradient(body, start: CGPoint(x: 0, y: -r), end: CGPoint(x: 0, y: r), options: [.drawsAfterEndLocation])
        }
        context.setLineWidth(4)
        context.setLineCap(.butt)
        for i in 0 ..< 72 {
            let a = Double(i) / 72 * Double.pi * 2
            context.setStrokeColor(i % 2 == 1 ? AvatarLook.paper.cg(0.07) : AvatarRGB(0x000A28).cg(0.09))
            context.move(to: CGPoint(x: cos(a) * 110, y: sin(a) * 110))
            context.addLine(to: CGPoint(x: cos(a) * r, y: sin(a) * r))
            context.strokePath()
        }
        glow(CGPoint(x: 0, y: 170), 120, [(AvatarRGB(0xA6F2FF), 1, 0), (AvatarRGB(0xA6F2FF), 0, 1)], in: context)
        context.restoreGState()
        if let well = makeGradient([(AvatarRGB(0x060414), 1, 0), (AvatarRGB(0x06051A), 0.96, 0.45), (AvatarRGB(0x080A32), 0, 1)]) {
            let center = CGPoint(x: 0, y: -14)
            context.drawRadialGradient(well, startCenter: center, startRadius: 70, endCenter: center, endRadius: 150, options: [.drawsBeforeStartLocation])
        }
        return context.makeImage()
    }

    static func gloss(_ strength: Double) -> CGImage? {
        let steps = 64
        guard let context = context(width: 1, height: steps), let data = context.data else { return nil }
        let row = context.bytesPerRow
        let pixels = data.bindMemory(to: UInt8.self, capacity: row * steps)
        let tones = AvatarFlower.petalTones.map(AvatarMesh.linear)
        for step in 0 ..< steps {
            let red = Double(AvatarFlower.tone(tones, along: 1 - pow(1 - (Double(step) + 0.5) / Double(steps), 1.3)).x)
            let nook = AvatarFlower.smooth((red - 0.24) / 0.68)
            for channel in 0 ..< 3 { pixels[step * row + channel] = UInt8(255 * nook * strength) }
            pixels[step * row + 3] = 255
        }
        return context.makeImage()
    }

    static func room() -> [CGImage] {
        let side = AvatarStage.roomSide
        return (0 ..< 6).compactMap { face in
            guard let context = context(width: side, height: side), let data = context.data else { return nil }
            let row = context.bytesPerRow
            let pixels = data.bindMemory(to: UInt8.self, capacity: row * side)
            for y in 0 ..< side {
                for x in 0 ..< side {
                    let direction = AvatarStage.wall(face, across: (Double(x) + 0.5) / Double(side), down: (Double(y) + 0.5) / Double(side))
                    let light = AvatarStage.shut(AvatarStage.room(toward: direction) / AvatarStage.brightest)
                    for channel in 0 ..< 3 { pixels[y * row + x * 4 + channel] = UInt8(255 * light) }
                    pixels[y * row + x * 4 + 3] = 255
                }
            }
            return context.makeImage()
        }
    }

    static func sun(side: Int) -> CGImage? {
        guard let context = context(side: side) else { return nil }
        let unit = CGFloat(side) / 512
        context.scaleBy(x: unit, y: unit)
        let center = CGPoint(x: 256, y: 256)
        if let halo = makeGradient([(AvatarRGB(0xFFCD5A), 0.95, 0), (AvatarRGB(0xFFBE46), 0.5, 0.45), (AvatarRGB(0xFFBE50), 0, 1)]) {
            context.drawRadialGradient(halo, startCenter: center, startRadius: 60, endCenter: center, endRadius: 256, options: [.drawsBeforeStartLocation])
        }
        guard let ray = makeGradient([(AvatarRGB(0xFFC440), 0.85, 0.3), (AvatarRGB(0xFFD264), 0, 1)]) else { return context.makeImage() }
        for r in 0 ..< 16 {
            let a = Double(r) / 16 * Double.pi * 2
            let half = r % 2 == 1 ? 0.05 : 0.09
            context.saveGState()
            context.move(to: center)
            context.addArc(center: center, radius: 256, startAngle: CGFloat(a - half), endAngle: CGFloat(a + half), clockwise: false)
            context.closePath()
            context.clip()
            context.drawLinearGradient(ray, start: center, end: CGPoint(x: 256 + cos(a) * 256, y: 256 + sin(a) * 256), options: [.drawsBeforeStartLocation])
            context.restoreGState()
        }
        return context.makeImage()
    }

    static func spot(side: Int, stops: [(AvatarRGB, Double, CGFloat)], inner: Double = 0) -> CGImage? {
        guard let context = context(side: side), let gradient = makeGradient(stops) else { return nil }
        let half = CGFloat(side) / 2
        let center = CGPoint(x: half, y: half)
        context.drawRadialGradient(gradient, startCenter: center, startRadius: half * CGFloat(inner), endCenter: center, endRadius: half, options: [.drawsBeforeStartLocation])
        return context.makeImage()
    }

    static func mote(side: Int) -> CGImage? {
        spot(side: side, stops: [(AvatarRGB(0xFFFAE1), 1, 0), (AvatarRGB(0xFFDC78), 0.85, 0.35), (AvatarRGB(0xFFC85A), 0, 1)])
    }

    static func pollen(side: Int) -> CGImage? {
        spot(side: side, stops: [(AvatarRGB(0xFFF8D2), 1, 0), (AvatarRGB(0xFFC428), 1, 0.28), (AvatarRGB(0xFFAA14), 0.45, 0.55), (AvatarRGB(0xFFA000), 0, 1)])
    }

    static func glowDisc(side: Int) -> CGImage? {
        spot(side: side, stops: [(AvatarLook.paper, 1, 0), (AvatarLook.paper, 0.55, 0.5), (AvatarLook.paper, 0, 1)], inner: 30.0 / 128)
    }

    static func ring(side: Int) -> CGImage? {
        spot(side: side, stops: [(AvatarLook.paper, 0, 0), (AvatarLook.paper, 1, 0.5), (AvatarLook.paper, 0, 1)], inner: 84.0 / 128)
    }
}

struct AvatarGlyph {
    let context: CGContext
    let time: Double
    let moodTime: Double

    func draw(_ mood: AvatarMood) {
        switch mood {
        case .listening: ear()
        case .preparing: hourglass()
        case .thinking: cloud()
        case .answering: pencil()
        case .waiting: hand()
        case .finished: done()
        case .failed: alert()
        case .stopped: halt()
        case .offline: noSignal()
        case .idle, .working: break
        }
    }

    private func stroke(_ width: CGFloat, _ alpha: Double = 1) {
        context.setAlpha(CGFloat(alpha))
        context.setLineWidth(width)
        context.setStrokeColor(AvatarLook.paper.cg())
        context.setLineCap(.round)
        context.setLineJoin(.round)
        context.strokePath()
    }

    private func fill(_ alpha: Double = 1) {
        context.setAlpha(CGFloat(alpha))
        context.setFillColor(AvatarLook.paper.cg())
        context.fillPath()
    }

    private func dot(_ x: Double, _ y: Double, _ r: Double) {
        context.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
    }

    private func rounded(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ r: Double) {
        context.addPath(CGPath(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerWidth: r, cornerHeight: r, transform: nil))
    }

    private func turn(around x: Double, _ y: Double, by angle: Double) {
        context.translateBy(x: x, y: y)
        context.rotate(by: CGFloat(angle))
        context.translateBy(x: -x, y: -y)
    }

    private func cut(_ body: () -> Void) {
        context.setBlendMode(.destinationOut)
        body()
        context.setBlendMode(.normal)
    }

    private func ear() {
        let t = time
        for i in 0 ..< 3 {
            let phase = (t * 0.8 + Double(i) / 3).truncatingRemainder(dividingBy: 1)
            let x = 18 + phase * 66
            context.addArc(center: CGPoint(x: x - 44, y: 134), radius: 50, startAngle: -.pi * 0.3, endAngle: .pi * 0.3, clockwise: false)
            stroke(17, 0.95 * sin(phase * Double.pi))
        }
        let perk = pow(max(0, sin(t * 2.4 * Double.pi / 2.6)), 6)
        context.saveGState()
        turn(around: 150, 214, by: -0.07 * perk)
        context.move(to: CGPoint(x: 110, y: 112))
        context.addCurve(to: CGPoint(x: 212, y: 112), control1: CGPoint(x: 110, y: 56), control2: CGPoint(x: 210, y: 50))
        context.addCurve(to: CGPoint(x: 176, y: 186), control1: CGPoint(x: 213, y: 150), control2: CGPoint(x: 182, y: 160))
        context.addCurve(to: CGPoint(x: 124, y: 206), control1: CGPoint(x: 170, y: 216), control2: CGPoint(x: 142, y: 226))
        stroke(20)
        context.move(to: CGPoint(x: 142, y: 122))
        context.addCurve(to: CGPoint(x: 182, y: 122), control1: CGPoint(x: 142, y: 94), control2: CGPoint(x: 182, y: 92))
        context.addCurve(to: CGPoint(x: 160, y: 164), control1: CGPoint(x: 182, y: 142), control2: CGPoint(x: 160, y: 144))
        stroke(17)
        context.restoreGState()
    }

    private func hourglass() {
        let t = time
        let cycle = (t / 3.2).truncatingRemainder(dividingBy: 1)
        let p = min(1, cycle / 0.84)
        let flip = cycle > 0.84 ? AvatarMotion.ease((cycle - 0.84) / 0.16) : 0
        context.saveGState()
        turn(around: 128, 128, by: flip * Double.pi)
        context.move(to: CGPoint(x: 72, y: 38))
        context.addLine(to: CGPoint(x: 184, y: 38))
        context.move(to: CGPoint(x: 72, y: 218))
        context.addLine(to: CGPoint(x: 184, y: 218))
        stroke(20)
        context.move(to: CGPoint(x: 90, y: 46))
        context.addCurve(to: CGPoint(x: 118, y: 128), control1: CGPoint(x: 90, y: 98), control2: CGPoint(x: 118, y: 110))
        context.addCurve(to: CGPoint(x: 90, y: 210), control1: CGPoint(x: 118, y: 146), control2: CGPoint(x: 90, y: 158))
        context.move(to: CGPoint(x: 166, y: 46))
        context.addCurve(to: CGPoint(x: 138, y: 128), control1: CGPoint(x: 166, y: 98), control2: CGPoint(x: 138, y: 110))
        context.addCurve(to: CGPoint(x: 166, y: 210), control1: CGPoint(x: 138, y: 146), control2: CGPoint(x: 166, y: 158))
        stroke(14)
        let top = 1 - p
        if top > 0.02 {
            let level = 122 - 58 * top
            let w = 8 + (122 - level) * 0.62
            context.move(to: CGPoint(x: 128, y: 124))
            context.addLine(to: CGPoint(x: 128 - w, y: level))
            context.addLine(to: CGPoint(x: 128 + w, y: level))
            context.closePath()
            fill()
        }
        if p > 0.01 {
            let pile = 10 + 46 * p
            context.move(to: CGPoint(x: 98, y: 204))
            context.addQuadCurve(to: CGPoint(x: 158, y: 204), control: CGPoint(x: 128, y: 204 - pile * 2))
            context.closePath()
            fill()
        }
        if p < 0.98, flip == 0 {
            context.move(to: CGPoint(x: 128, y: 126))
            context.addLine(to: CGPoint(x: 128, y: 200 - 30 * p))
            let phase = (-t * 60).truncatingRemainder(dividingBy: 18) + 18
            context.setLineDash(phase: CGFloat(phase), lengths: [8, 10])
            stroke(6)
            context.setLineDash(phase: 0, lengths: [])
        }
        context.restoreGState()
    }

    private func cloud() {
        let t = time
        dot(46, 214, 11)
        fill()
        dot(76, 182, 18)
        fill()
        context.saveGState()
        context.translateBy(x: 150, y: 112)
        context.scaleBy(x: CGFloat(1 + 0.03 * sin(t * 2.4)), y: CGFloat(1 + 0.03 * sin(t * 2.4 + 1)))
        let puff = CGMutablePath()
        puff.addArc(center: CGPoint(x: -40, y: 8), radius: 36, startAngle: .pi * 0.55, endAngle: .pi * 1.45, clockwise: false)
        puff.addArc(center: CGPoint(x: 0, y: -24), radius: 40, startAngle: .pi * 1.1, endAngle: .pi * 1.9, clockwise: false)
        puff.addArc(center: CGPoint(x: 44, y: 4), radius: 34, startAngle: .pi * 1.45, endAngle: .pi * 0.4, clockwise: false)
        puff.addArc(center: CGPoint(x: 0, y: 36), radius: 36, startAngle: .pi * 0.1, endAngle: .pi * 0.9, clockwise: false)
        puff.closeSubpath()
        context.addPath(puff)
        fill()
        cut {
            for i in 0 ..< 3 where (t * 1.6).truncatingRemainder(dividingBy: 3) > Double(i) {
                dot(-30 + Double(i) * 30, 6, 9)
                fill()
            }
        }
        context.restoreGState()
    }

    private func pencil() {
        let t = time
        let cycle = (t * 0.45).truncatingRemainder(dividingBy: 1)
        let length = min(1, cycle / 0.8)
        var tip = CGPoint(x: 30, y: 222)
        var q = 0.0
        while q <= length + 0.001 {
            tip = CGPoint(x: 30 + q * 118, y: 222 - 9 * sin(q * Double.pi * 6))
            if q == 0 { context.move(to: tip) } else { context.addLine(to: tip) }
            q += 0.01
        }
        stroke(12, min(1, (1 - cycle) * 8))
        context.saveGState()
        context.translateBy(x: tip.x, y: tip.y)
        context.rotate(by: CGFloat(0.5 + 0.07 * sin(t * 12)))
        context.addLines(between: [CGPoint(x: 0, y: 0), CGPoint(x: 21, y: -40), CGPoint(x: 21, y: -146), CGPoint(x: -21, y: -146), CGPoint(x: -21, y: -40)])
        context.closePath()
        fill()
        context.move(to: CGPoint(x: -21, y: -168))
        context.addLine(to: CGPoint(x: -21, y: -150))
        context.addLine(to: CGPoint(x: 21, y: -150))
        context.addLine(to: CGPoint(x: 21, y: -168))
        context.addQuadCurve(to: CGPoint(x: 0, y: -186), control: CGPoint(x: 21, y: -186))
        context.addQuadCurve(to: CGPoint(x: -21, y: -168), control: CGPoint(x: -21, y: -186))
        context.closePath()
        fill()
        cut {
            context.move(to: CGPoint(x: -23, y: -40))
            for k in 0 ... 6 {
                context.addLine(to: CGPoint(x: -21 + Double(k) * 7, y: k % 2 == 1 ? -46 : -38))
            }
            context.addLine(to: CGPoint(x: 23, y: -40))
            context.setLineWidth(5)
            context.setLineJoin(.round)
            context.strokePath()
            context.fill([
                CGRect(x: -8, y: -112, width: 4, height: 62), CGRect(x: 5, y: -112, width: 4, height: 62),
                CGRect(x: -24, y: -122, width: 48, height: 5), CGRect(x: -24, y: -134, width: 48, height: 4),
                CGRect(x: -24, y: -152, width: 48, height: 5), CGRect(x: -12, y: -16, width: 24, height: 5),
            ])
        }
        context.restoreGState()
    }

    private func hand() {
        let t = time
        let wave = sin(t * 5.2) * (0.6 + 0.4 * sin(t * 0.9))
        context.saveGState()
        turn(around: 128, 228, by: 0.16 * wave)
        rounded(84, 120, 104, 108, 34)
        fill()
        for (x, y) in [(98.0, 66.0), (124, 44), (150, 48), (174, 72)] {
            context.move(to: CGPoint(x: x, y: y))
            context.addLine(to: CGPoint(x: x, y: 150))
            stroke(22)
        }
        context.move(to: CGPoint(x: 96, y: 186))
        context.addLine(to: CGPoint(x: 60, y: 138))
        stroke(24)
        cut {
            context.fill([111.0, 137, 162].map { CGRect(x: $0 - 1.5, y: 52, width: 3, height: 74) })
        }
        context.restoreGState()
    }

    private func done() {
        let st = moodTime
        let p = min(1, max(0, (st - 0.15) / 0.45))
        let spring: Double = st > 0.6 ? sin(min(1, st / 0.9) * Double.pi) : 0
        let bounce: Double = 1 + 0.18 * spring
        context.saveGState()
        context.translateBy(x: 128, y: 128)
        context.scaleBy(x: CGFloat(bounce), y: CGFloat(bounce))
        context.translateBy(x: -128, y: -128)
        dot(128, 128, 80)
        stroke(16)
        let size = 38.0
        let a = CGPoint(x: 128 - size, y: 134)
        let b = CGPoint(x: 128 - size * 0.3, y: 134 + size * 0.7)
        let c = CGPoint(x: 128 + size, y: 134 - size * 0.75)
        let first = ((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y)).squareRoot()
        let second = ((c.x - b.x) * (c.x - b.x) + (c.y - b.y) * (c.y - b.y)).squareRoot()
        let drawn = CGFloat(p) * (first + second)
        context.move(to: a)
        if drawn <= first {
            context.addLine(to: CGPoint(x: a.x + (b.x - a.x) * drawn / first, y: a.y + (b.y - a.y) * drawn / first))
        } else {
            let q = (drawn - first) / second
            context.addLine(to: b)
            context.addLine(to: CGPoint(x: b.x + (c.x - b.x) * q, y: b.y + (c.y - b.y) * q))
        }
        stroke(22)
        context.restoreGState()
    }

    private func alert() {
        context.saveGState()
        context.translateBy(x: 128, y: 210)
        context.rotate(by: CGFloat(0.12 * sin(time * 2.4) * max(0.3, 1 - moodTime * 0.2)))
        rounded(-17, -176, 34, 112, 17)
        fill()
        dot(0, -26, 19)
        fill()
        context.restoreGState()
    }

    private func halt() {
        let half = 30 * AvatarMotion.ease(moodTime * 3)
        dot(128, 128, 78)
        stroke(18)
        guard half > 1 else { return }
        rounded(128 - half, 128 - half, half * 2, half * 2, min(half, 10))
        fill()
    }

    private func noSignal() {
        let step = Int((time * 1.6).rounded(.down)) % 4
        dot(128, 200, 15)
        fill()
        for i in 0 ..< 3 {
            context.addArc(center: CGPoint(x: 128, y: 200), radius: CGFloat(50 + i * 42), startAngle: -.pi * 0.78, endAngle: -.pi * 0.22, clockwise: false)
            stroke(18, step > i ? 0.9 : 0.3)
        }
        context.move(to: CGPoint(x: 60, y: 70))
        context.addLine(to: CGPoint(x: 196, y: 206))
        stroke(18)
    }
}
