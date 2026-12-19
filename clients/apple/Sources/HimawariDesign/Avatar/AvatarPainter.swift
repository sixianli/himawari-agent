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
    static let dome = AvatarRGB(0xFBE3B6)
    static let eye = AvatarRGB(0x3A2212)
    static let iris = AvatarRGB(0x7A4A26)
    static let cheek = AvatarRGB(0xFF8F7E)
    static let mouth = AvatarRGB(0x7A4022)
    static let mouthInside = AvatarRGB(0x6E2318)
    static let tongue = AvatarRGB(0xFF8A87)
    static let tongueTip = AvatarRGB(0xFF8F8C)
    static let petals = [AvatarRGB(0xC47A19), AvatarRGB(0xEFB640), AvatarRGB(0xFCD980)]
    static let ink = AvatarRGB(0x5A3517)
    static let paper = AvatarRGB(0xFFFFFF)
    static let star = AvatarRGB(0xFFE08A)
    static let drop = AvatarRGB(0xA6DCFF)
    static let headSize = (x: 1.2, y: 1.12, z: 0.82)

    static func petalColor(along t: Double, across u: Double, shade: Double) -> AvatarRGB {
        let base = t < 0.5 ? petals[0].mixed(with: petals[1], t / 0.5) : petals[1].mixed(with: petals[2], (t - 0.5) / 0.5)
        return base.scaled((1 - 0.16 * pow(abs(u), 3)) * shade)
    }
}

enum AvatarPainter {
    static func context(side: Int) -> CGContext? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.translateBy(x: 0, y: CGFloat(side))
        context.scaleBy(x: 1, y: -1)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        return context
    }

    static func face(_ features: AvatarFeatures, side: Int) -> CGImage? {
        guard let context = context(side: side) else { return nil }
        let s = Double(side)
        let k = s / 2
        let head = AvatarLook.headSize
        let px: (Double) -> CGFloat = { CGFloat(($0 / head.x + 1) / 2 * s) }
        let py: (Double) -> CGFloat = { CGFloat((1 - ($0 / head.y + 1) / 2) * s) }
        cheeks(features.blush, in: context, k: k, x: px, y: py)
        arcEyes(features, in: context, k: k, x: px, y: py)
        brows(features, in: context, k: k, x: px, y: py)
        mouth(features, in: context, k: k, x: px, y: py)
        return context.makeImage()
    }

    private static func cheeks(_ blush: Double, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        guard blush > 0.02, let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [AvatarLook.cheek.cg(), AvatarLook.cheek.cg(0)] as CFArray, locations: [0, 1]) else { return }
        let alpha = min(1, 0.2 + blush * 0.6)
        for direction in [-1.0, 1.0] {
            let center = CGPoint(x: x(direction * 0.58), y: y(-0.2))
            context.saveGState()
            context.setAlpha(alpha)
            context.translateBy(x: center.x, y: center.y)
            context.scaleBy(x: 1, y: 0.15 / 0.24)
            context.drawRadialGradient(gradient, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: CGFloat(0.24 * k), options: [])
            context.restoreGState()
        }
    }

    private static func arcEyes(_ f: AvatarFeatures, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        let amount = max(f.arc, f.arcDown)
        guard amount > 0.03 else { return }
        context.saveGState()
        context.setAlpha(min(1, amount))
        context.setStrokeColor(AvatarLook.eye.cg())
        context.setLineWidth(CGFloat(0.065 * k))
        let direction: CGFloat = f.arc >= f.arcDown ? -1 : 1
        for side in [-1.0, 1.0] {
            let cx = x(side * 0.37)
            let cy = y(0.06)
            let half = CGFloat(0.15 * k)
            context.move(to: CGPoint(x: cx - half, y: cy + direction * CGFloat(-0.02 * k)))
            context.addQuadCurve(to: CGPoint(x: cx + half, y: cy + direction * CGFloat(-0.02 * k)), control: CGPoint(x: cx, y: cy + direction * CGFloat(0.13 * k)))
            context.strokePath()
        }
        context.restoreGState()
    }

    private static func brows(_ f: AvatarFeatures, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        guard f.browA > 0.03 else { return }
        context.saveGState()
        context.setAlpha(min(1, f.browA) * 0.85)
        context.setStrokeColor(AvatarLook.eye.cg())
        context.setLineWidth(CGFloat(0.05 * k))
        for side in [-1.0, 1.0] {
            let raise = (f.browUp + f.browSkew * side * 0.6) * 0.07
            let cx = x(side * 0.37)
            let cy = y(0.37 + raise)
            let half = CGFloat(0.12 * k)
            let worry = CGFloat(f.browTilt * k)
            let s = CGFloat(side)
            context.move(to: CGPoint(x: cx - s * half, y: cy - worry * 0.07))
            context.addQuadCurve(to: CGPoint(x: cx + s * half, y: cy + worry * 0.035), control: CGPoint(x: cx, y: cy - CGFloat(0.045 * k)))
            context.strokePath()
        }
        context.restoreGState()
    }

    private static func mouth(_ f: AvatarFeatures, in context: CGContext, k: Double, x: (Double) -> CGFloat, y: (Double) -> CGFloat) {
        let open = max(0, f.open)
        let wide = max(0.45, f.wide)
        let smile = f.smile
        let round = min(1, max(0, f.round))
        let mx = Double(x(f.side * 0.07))
        let my = Double(y(-0.37))
        let halfW = 0.25 * k * wide * (1 - 0.4 * round)
        let lift = smile * 0.055 * k
        let left = (x: mx - halfW, y: my - lift + f.side * 0.03 * k)
        let right = (x: mx + halfW, y: my - lift - f.side * 0.03 * k)
        if open < 0.06 {
            context.setStrokeColor(AvatarLook.mouth.cg())
            context.setLineWidth(CGFloat(0.06 * k))
            let depth = (0.05 + max(0, smile) * 0.1 - max(0, -smile) * 0.13) * k
            context.move(to: CGPoint(x: left.x, y: left.y))
            if f.cat > 0.5 {
                let midY = my - lift * 0.4 + 0.012 * k
                context.addQuadCurve(to: CGPoint(x: mx, y: midY), control: CGPoint(x: (left.x + mx) / 2, y: my + depth * 1.15))
                context.addQuadCurve(to: CGPoint(x: right.x, y: right.y), control: CGPoint(x: (right.x + mx) / 2, y: my + depth * 1.15))
            } else {
                context.addQuadCurve(to: CGPoint(x: right.x, y: right.y), control: CGPoint(x: mx, y: my + depth * 1.6 - lift))
            }
            context.strokePath()
            if f.poke > 0.05 {
                let rect = CGRect(x: -0.055 * k, y: -0.065 * k * f.poke, width: 0.11 * k, height: 0.13 * k * f.poke)
                context.saveGState()
                context.translateBy(x: right.x - 0.06 * k, y: right.y + 0.045 * k * f.poke)
                context.rotate(by: -0.4)
                context.setFillColor(AvatarLook.tongueTip.cg())
                context.fillEllipse(in: rect)
                context.setStrokeColor(AvatarLook.mouth.cg())
                context.setLineWidth(CGFloat(0.025 * k))
                context.strokeEllipse(in: rect)
                context.restoreGState()
            }
            return
        }
        let h = open * 0.34 * k * (1 + 0.25 * max(0, smile))
        let n = 24
        var top: [CGPoint] = []
        var bottom: [CGPoint] = []
        for i in 0 ... n {
            let s = Double(i) / Double(n)
            let px = left.x + (right.x - left.x) * s
            let base = left.y + (right.y - left.y) * s
            let arch = sin(Double.pi * s)
            let flat = pow(arch, 0.55)
            let topY = base + arch * 0.025 * k * smile - flat * h * 0.5 * round
            let bottomY = base + pow(arch, 0.85 - 0.3 * round) * h * (1 - 0.2 * round) + arch * max(0, -smile) * -0.02 * k
            top.append(CGPoint(x: px, y: topY))
            bottom.append(CGPoint(x: px, y: max(bottomY, topY + 0.004 * k)))
        }
        let shape = CGMutablePath()
        shape.addLines(between: top + bottom.reversed())
        shape.closeSubpath()
        context.addPath(shape)
        context.setFillColor(AvatarLook.mouthInside.cg())
        context.fillPath()
        let tongue = max(0, f.tongue)
        if tongue > 0.04 {
            context.saveGState()
            context.addPath(shape)
            context.clip()
            let centerY = Double(bottom[n / 2].y) + 0.01 * k
            let rx = halfW * 0.62
            let ry = max(0.02 * k, h * 0.5 * tongue)
            context.setFillColor(AvatarLook.tongue.cg())
            context.fillEllipse(in: CGRect(x: mx + f.side * 0.04 * k - rx, y: centerY - ry, width: rx * 2, height: ry * 2))
            context.restoreGState()
        }
        context.addPath(shape)
        context.setStrokeColor(AvatarLook.mouth.cg())
        context.setLineWidth(CGFloat(0.032 * k))
        context.strokePath()
    }

    static func symbol(for mood: AvatarMood, time t: Double, moodTime st: Double, side: Int) -> CGImage? {
        guard mood.showsSymbol, let context = context(side: side) else { return nil }
        let unit = CGFloat(side) / 256
        context.scaleBy(x: unit, y: unit)
        let show = min(1, st * 4)
        let grow = CGFloat(0.6 + 0.4 * AvatarMotion.ease(st * 3))
        context.setAlpha(show)
        context.translateBy(x: 128, y: 128)
        context.scaleBy(x: grow, y: grow)
        context.translateBy(x: -128, y: -128)
        switch mood {
        case .waiting:
            let b = pow(max(0, sin(t * 2.6)), 6)
            context.translateBy(x: 128, y: 150 - b * 26)
            context.rotate(by: -0.25 * b + 0.12)
            question(in: context)
        case .offline:
            for i in 0 ..< 3 {
                let p = (t * 0.42 + Double(i) / 3).truncatingRemainder(dividingBy: 1)
                let size = 0.55 + p * 0.75
                context.saveGState()
                context.setAlpha(show * min(1, p * 5) * min(1, (1 - p) * 4))
                context.translateBy(x: 70 + p * 120, y: 210 - p * 160)
                context.scaleBy(x: size, y: size)
                context.rotate(by: -0.2 + 0.3 * sin(t * 2 + Double(i)))
                zed(in: context)
                context.restoreGState()
            }
        case .thinking:
            ink(circle(42, 214, 10), fill: AvatarLook.paper, width: 10, in: context)
            ink(circle(72, 182, 17), fill: AvatarLook.paper, width: 12, in: context)
            let cloud = CGMutablePath()
            cloud.addArc(center: CGPoint(x: 110, y: 120), radius: 34, startAngle: .pi * 0.6, endAngle: .pi * 1.45, clockwise: false)
            cloud.addArc(center: CGPoint(x: 150, y: 88), radius: 38, startAngle: .pi * 1.1, endAngle: .pi * 1.9, clockwise: false)
            cloud.addArc(center: CGPoint(x: 196, y: 112), radius: 32, startAngle: .pi * 1.45, endAngle: .pi * 0.35, clockwise: false)
            cloud.addArc(center: CGPoint(x: 150, y: 150), radius: 36, startAngle: .pi * 0.1, endAngle: .pi * 0.9, clockwise: false)
            cloud.closeSubpath()
            ink(cloud, fill: AvatarLook.paper, width: 14, in: context)
            for i in 0 ..< 3 {
                let a = 0.35 + 0.65 * max(0, sin(t * 5 - Double(i) * 0.9))
                context.setAlpha(show * a)
                context.setFillColor(AvatarLook.ink.cg())
                context.addPath(circle(124 + Double(i) * 28, 120 - 6 * a, 9))
                context.fillPath()
            }
        case .working:
            context.translateBy(x: 140, y: 118)
            context.rotate(by: t * 2.2)
            let gear = CGMutablePath()
            var corners: [CGPoint] = []
            for i in 0 ..< 16 {
                let a = Double(i) / 16 * Double.pi * 2
                let r = i % 2 == 0 ? 74.0 : 56.0
                corners.append(CGPoint(x: cos(a - 0.17) * r, y: sin(a - 0.17) * r))
                corners.append(CGPoint(x: cos(a + 0.17) * r, y: sin(a + 0.17) * r))
            }
            gear.addLines(between: corners)
            gear.closeSubpath()
            gear.addEllipse(in: CGRect(x: -24, y: -24, width: 48, height: 48))
            ink(gear, fill: AvatarLook.paper, width: 16, evenOdd: true, in: context)
        case .answering:
            let bubble = CGMutablePath()
            bubble.move(to: CGPoint(x: 78, y: 60))
            bubble.addLine(to: CGPoint(x: 206, y: 60))
            bubble.addQuadCurve(to: CGPoint(x: 236, y: 90), control: CGPoint(x: 236, y: 60))
            bubble.addLine(to: CGPoint(x: 236, y: 132))
            bubble.addQuadCurve(to: CGPoint(x: 206, y: 162), control: CGPoint(x: 236, y: 162))
            bubble.addLine(to: CGPoint(x: 104, y: 162))
            bubble.addLine(to: CGPoint(x: 58, y: 206))
            bubble.addLine(to: CGPoint(x: 70, y: 160))
            bubble.addQuadCurve(to: CGPoint(x: 48, y: 132), control: CGPoint(x: 48, y: 154))
            bubble.addLine(to: CGPoint(x: 48, y: 90))
            bubble.addQuadCurve(to: CGPoint(x: 78, y: 60), control: CGPoint(x: 48, y: 60))
            bubble.closeSubpath()
            ink(bubble, fill: AvatarLook.paper, width: 16, in: context)
            for i in 0 ..< 3 {
                let a = max(0, sin(t * 7 - Double(i) * 0.8))
                context.setFillColor(AvatarLook.ink.cg())
                context.addPath(circle(100 + Double(i) * 42, 112 - a * 10, 12))
                context.fillPath()
            }
        case .failed:
            let p = (t * 0.55).truncatingRemainder(dividingBy: 1)
            context.setAlpha(show * min(1, p * 6) * min(1, (1 - p) * 5))
            context.translateBy(x: 96, y: 96 + p * 70)
            let drop = CGMutablePath()
            drop.move(to: CGPoint(x: 0, y: -56))
            drop.addCurve(to: CGPoint(x: 40, y: 18), control1: CGPoint(x: 22, y: -24), control2: CGPoint(x: 40, y: -4))
            drop.addArc(center: CGPoint(x: 0, y: 18), radius: 40, startAngle: 0, endAngle: .pi, clockwise: false)
            drop.addCurve(to: CGPoint(x: 0, y: -56), control1: CGPoint(x: -40, y: -4), control2: CGPoint(x: -22, y: -24))
            drop.closeSubpath()
            ink(drop, fill: AvatarLook.drop, width: 14, in: context)
            context.saveGState()
            context.translateBy(x: -14, y: 14)
            context.rotate(by: -0.3)
            context.setFillColor(AvatarLook.paper.cg())
            context.fillEllipse(in: CGRect(x: -8, y: -14, width: 16, height: 28))
            context.restoreGState()
        case .listening:
            for i in 0 ..< 3 {
                let a = 0.25 + 0.75 * max(0, sin(t * 4 - Double(i) * 0.9))
                context.setAlpha(show * a)
                let wave = CGMutablePath()
                wave.addArc(center: CGPoint(x: 70, y: 190), radius: 46 + Double(i) * 40, startAngle: -.pi * 0.45, endAngle: -.pi * 0.05, clockwise: false)
                context.addPath(wave)
                context.setLineWidth(26)
                context.setStrokeColor(AvatarLook.ink.cg())
                context.strokePath()
                context.addPath(wave)
                context.setLineWidth(12)
                context.setStrokeColor(AvatarLook.paper.cg())
                context.strokePath()
            }
        case .preparing:
            for i in 0 ..< 3 {
                let b = max(0, sin(t * 7 - Double(i) * 0.9))
                ink(circle(76 + Double(i) * 52, 140 - b * 26, 18), fill: AvatarLook.paper, width: 12, in: context)
            }
        case .idle, .finished:
            break
        }
        return context.makeImage()
    }

    static func star(side: Int) -> CGImage? {
        guard let context = context(side: side) else { return nil }
        let unit = CGFloat(side) / 128
        context.scaleBy(x: unit, y: unit)
        context.translateBy(x: 64, y: 64)
        let star = CGMutablePath()
        star.addLines(between: (0 ..< 8).map { i in
            let r = i % 2 == 0 ? 54.0 : 15.0
            let a = Double(i) / 8 * Double.pi * 2 - Double.pi / 2
            return CGPoint(x: cos(a) * r, y: sin(a) * r)
        })
        star.closeSubpath()
        ink(star, fill: AvatarLook.star, width: 12, in: context)
        return context.makeImage()
    }

    private static func circle(_ x: Double, _ y: Double, _ r: Double) -> CGPath {
        CGPath(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2), transform: nil)
    }

    private static func ink(_ path: CGPath, fill: AvatarRGB, width: CGFloat, evenOdd: Bool = false, in context: CGContext) {
        context.addPath(path)
        context.setLineWidth(width)
        context.setStrokeColor(AvatarLook.ink.cg())
        context.strokePath()
        context.addPath(path)
        context.setFillColor(fill.cg())
        context.fillPath(using: evenOdd ? .evenOdd : .winding)
    }

    private static func question(in context: CGContext) {
        let hook = CGMutablePath()
        hook.addArc(center: CGPoint(x: 0, y: -26), radius: 30, startAngle: .pi * 1.05, endAngle: .pi * 2.4, clockwise: false)
        hook.addLine(to: CGPoint(x: 0, y: 12))
        hook.addLine(to: CGPoint(x: 0, y: 20))
        outlined(hook, width: 20, outline: 11, in: context)
        context.setFillColor(AvatarLook.ink.cg())
        context.addPath(circle(0, 50, 17))
        context.fillPath()
        context.setFillColor(AvatarLook.paper.cg())
        context.addPath(circle(0, 50, 9))
        context.fillPath()
    }

    private static func zed(in context: CGContext) {
        let letter = CGMutablePath()
        letter.addLines(between: [CGPoint(x: -18, y: -20), CGPoint(x: 18, y: -20), CGPoint(x: -18, y: 20), CGPoint(x: 18, y: 20)])
        outlined(letter, width: 11, outline: 7, in: context)
    }

    private static func outlined(_ path: CGPath, width: CGFloat, outline: CGFloat, in context: CGContext) {
        context.addPath(path)
        context.setLineWidth(width + outline * 2)
        context.setStrokeColor(AvatarLook.ink.cg())
        context.strokePath()
        context.addPath(path)
        context.setLineWidth(width)
        context.setStrokeColor(AvatarLook.paper.cg())
        context.strokePath()
    }
}
