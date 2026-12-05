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
            TimelineView(.animation) { context in
                disc(startsEmpty: startsEmpty) { seeds in growth(at: context.date, seeds: seeds) }
            }
        } else {
            disc(startsEmpty: false) { seeds in SunflowerSeeds.resting(seeds: seeds) }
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
                    bead(seed, in: rect, context: context)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private func bead(_ seed: SunflowerSeed, in rect: CGRect, context: GraphicsContext) {
        let drop = rect.height * SunflowerSeeds.beadShadowDrop
        context.fill(
            Path(ellipseIn: rect.offsetBy(dx: 0, dy: drop)),
            with: .color(.black.opacity(SunflowerSeeds.beadShadowOpacity * seed.opacity))
        )
        let stops = SunflowerSeeds.beadStops(red: seed.red, green: seed.green, blue: seed.blue).map {
            Gradient.Stop(color: Color(.sRGB, red: $0.red, green: $0.green, blue: $0.blue, opacity: seed.opacity), location: $0.location)
        }
        let light = CGPoint(
            x: rect.minX + rect.width * SunflowerSeeds.beadLight.x,
            y: rect.minY + rect.height * SunflowerSeeds.beadLight.y
        )
        let reach = hypot(rect.maxX - light.x, rect.maxY - light.y)
        context.fill(
            Path(ellipseIn: rect),
            with: .radialGradient(Gradient(stops: stops), center: light, startRadius: 0, endRadius: reach)
        )
    }
}

extension EnvironmentValues {
    @Entry public var stillFrames = false
}
