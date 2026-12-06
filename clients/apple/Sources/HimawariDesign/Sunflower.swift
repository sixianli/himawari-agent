import CoreGraphics
import Foundation
import SwiftUI

public struct SunflowerMark: View {
    public enum Motion: Equatable, Sendable {
        case still
        case idling
        case growing
        case flowing(speed: Double)
        case growingOnce(from: Date)
    }

    public enum Finish: Equatable, Sendable {
        case flat
        case beads
    }

    private let motion: Motion
    private let seeds: Int?
    private let finish: Finish
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames
    @Environment(\.colorScheme) private var colorScheme

    public init(growing: Bool = false) {
        motion = growing ? .growing : .still
        seeds = nil
        finish = .flat
    }

    public init(motion: Motion, seeds: Int? = nil, finish: Finish = .flat) {
        self.motion = motion
        self.seeds = seeds
        self.finish = finish
    }

    public init(finish: Finish) {
        motion = .still
        seeds = nil
        self.finish = finish
    }

    public var body: some View {
        if motion != .still && !reduceMotion && !stillFrames {
            TimelineView(.animation(minimumInterval: frameInterval)) { context in
                disc(startsEmpty: startsEmpty) { seeds in growth(at: context.date, seeds: seeds) }
            }
        } else {
            disc(startsEmpty: false) { seeds in SunflowerSeeds.resting(seeds: seeds) }
        }
    }

    private var frameInterval: Double? {
        switch motion {
        case .idling: SunflowerSeeds.idleFrameInterval
        case .still, .growing, .flowing, .growingOnce: nil
        }
    }

    private var startsEmpty: Bool {
        switch motion {
        case .growingOnce: true
        case .still, .idling, .growing, .flowing: false
        }
    }

    private func growth(at date: Date, seeds: Int) -> Double {
        switch motion {
        case .still:
            return SunflowerSeeds.resting(seeds: seeds)
        case .idling:
            return SunflowerSeeds.idling(seconds: date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 10_000), seeds: seeds)
        case .growing:
            let seconds = date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 10_000)
            return SunflowerSeeds.resting(seeds: seeds) + seconds * SunflowerSeeds.growthPerSecond(seeds: seeds)
        case let .flowing(speed):
            return SunflowerSeeds.flowing(seconds: date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 10_000), seeds: seeds, speed: speed)
        case let .growingOnce(start):
            return SunflowerSeeds.growingOnce(seconds: date.timeIntervalSince(start), seeds: seeds)
        }
    }

    private func disc(startsEmpty: Bool, growth growthFor: @escaping (Int) -> Double) -> some View {
        Canvas { context, size in
            let side = min(size.width, size.height)
            let seeds = self.seeds ?? SunflowerSeeds.seedCount(forDiameter: side)
            let growth = growthFor(seeds)
            let scale = side * SunflowerSeeds.frameShare / (2 * SunflowerSeeds.reach(seeds: seeds))
            let dx = size.width / 2 - SunflowerSeeds.center * scale
            let dy = size.height / 2 - SunflowerSeeds.center * scale
            for seed in SunflowerSeeds.at(growth: growth, seeds: seeds, startsEmpty: startsEmpty, onLight: colorScheme == .light) where seed.radius > 0 {
                let r = seed.radius * scale
                let rect = CGRect(x: dx + seed.x * scale - r, y: dy + seed.y * scale - r, width: r * 2, height: r * 2)
                switch finish {
                case .flat:
                    context.fill(
                        Path(ellipseIn: rect),
                        with: .color(Color(.sRGB, red: seed.red, green: seed.green, blue: seed.blue, opacity: seed.opacity))
                    )
                case .beads:
                    if let bead = BeadSprite.image(red: seed.red, green: seed.green, blue: seed.blue) {
                        var layer = context
                        layer.opacity = seed.opacity
                        layer.draw(bead, in: BeadSprite.frame(for: rect))
                    } else {
                        context.fill(Path(ellipseIn: rect), with: .color(Color(.sRGB, red: seed.red, green: seed.green, blue: seed.blue, opacity: seed.opacity)))
                    }
                }
            }
        }
        .accessibilityHidden(true)
    }
}

enum BeadSprite {
    static let pixels = 48

    private static let lock = NSLock()
    nonisolated(unsafe) private static var made: [Int: Image?] = [:]

    static func frame(for rect: CGRect) -> CGRect {
        CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height * (1 + SunflowerSeeds.beadShadowDrop))
    }

    static func image(red: Double, green: Double, blue: Double) -> Image? {
        let key = Int((red * 255).rounded()) << 16 | Int((green * 255).rounded()) << 8 | Int((blue * 255).rounded())
        return lock.withLock {
            if let image = made[key] { return image }
            let image = render(red: red, green: green, blue: blue).map { Image(decorative: $0, scale: 1) }
            made[key] = image
            return image
        }
    }

    private static func render(red: Double, green: Double, blue: Double) -> CGImage? {
        let side = CGFloat(pixels)
        let height = Int((side * (1 + SunflowerSeeds.beadShadowDrop)).rounded(.up))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: pixels, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 1, y: -1)
        let rect = CGRect(x: 0, y: 0, width: side, height: side)
        context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: SunflowerSeeds.beadShadowOpacity))
        context.fillEllipse(in: rect.offsetBy(dx: 0, dy: side * SunflowerSeeds.beadShadowDrop))
        let stops = SunflowerSeeds.beadStops(red: red, green: green, blue: blue)
        let colors = stops.map { CGColor(srgbRed: $0.red, green: $0.green, blue: $0.blue, alpha: 1) } as CFArray
        var locations = stops.map { CGFloat($0.location) }
        guard let gradient = CGGradient(colorsSpace: space, colors: colors, locations: &locations) else { return nil }
        let light = CGPoint(x: side * SunflowerSeeds.beadLight.x, y: side * SunflowerSeeds.beadLight.y)
        let reach = hypot(rect.maxX - light.x, rect.maxY - light.y)
        context.addEllipse(in: rect)
        context.clip()
        context.drawRadialGradient(gradient, startCenter: light, startRadius: 0, endCenter: light, endRadius: reach, options: [.drawsAfterEndLocation])
        return context.makeImage()
    }
}

extension EnvironmentValues {
    @Entry public var stillFrames = false
}
