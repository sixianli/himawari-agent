import Foundation
import CoreGraphics

public struct SunflowerSeed: Sendable, Equatable {
    public let x: Double
    public let y: Double
    public let radius: Double
    public let red: Double
    public let green: Double
    public let blue: Double
    public let opacity: Double
}

public struct BeadStop: Sendable, Equatable {
    public let location: Double
    public let red: Double
    public let green: Double
    public let blue: Double
}

public enum SunflowerSeeds {
    public static let seedCount = 55
    static let goldenAngle = Double.pi * (3 - 5.0.squareRoot())
    static let center = 24.0
    static let discRadius = 19.7
    static let newestShare = 0.06
    static let birthSeconds = 1.2
    static let fadeSeeds = 1.5
    static let smallestSeed = 0.8
    static let seedGrowth = 1.33
    static let frameShare = 0.94
    static let newSeedOnDark = (255.0, 236.0, 170.0)
    static let newSeedOnLight = (154.0, 98.0, 0.0)
    static let seedOnDark = (245.0, 178.0, 48.0)
    static let seedOnLight = (210.0, 124.0, 18.0)

    static let beadHighlight = (1.0, 246.0 / 255, 214.0 / 255)
    public static let beadLight = CGPoint(x: 0.34, y: 0.28)
    public static let beadShadowDrop = 0.12
    public static let beadShadowOpacity = 0.45

    public static func beadStops(red: Double, green: Double, blue: Double) -> [BeadStop] {
        let toward = { (target: (Double, Double, Double), share: Double, location: Double) in
            BeadStop(
                location: location,
                red: red + (target.0 - red) * share,
                green: green + (target.1 - green) * share,
                blue: blue + (target.2 - blue) * share
            )
        }
        return [
            toward(beadHighlight, 0.85, 0),
            toward(beadHighlight, 0.35, 0.18),
            toward(beadHighlight, 0, 0.45),
            toward((0, 0, 0), 0.2, 0.8),
            toward((0, 0, 0), 0.42, 1),
        ]
    }

    static let tiers: [(diameter: Double, seeds: Int)] = [(28, 21), (46, 34), (56, 55)]
    static let largestTier = 105
    public static let fullGrowthSeconds = 16.0
    public static let idleFrameInterval = 1.0 / 30
    public static let idleShareOfGrowth = 0.1

    public static func seedCount(forDiameter diameter: Double) -> Int {
        tiers.first { diameter <= $0.diameter }?.seeds ?? largestTier
    }

    static func seedScale(_ seeds: Int) -> Double {
        (Double(seedCount) / Double(seeds)).squareRoot()
    }

    public static func reach(seeds: Int = seedCount) -> Double {
        discRadius + (smallestSeed + seedGrowth) * seedScale(seeds)
    }

    public static func resting(seeds: Int = seedCount) -> Double {
        Double(seeds + 8)
    }

    public static func growthPerSecond(seeds: Int) -> Double {
        Double(seeds) / fullGrowthSeconds
    }

    public static func idling(seconds: Double, seeds: Int) -> Double {
        resting(seeds: seeds) + max(0, seconds) * growthPerSecond(seeds: seeds) * idleShareOfGrowth
    }

    public static func flowing(seconds: Double, seeds: Int, speed: Double) -> Double {
        resting(seeds: seeds) + max(0, seconds) * growthPerSecond(seeds: seeds) * speed
    }

    public static func growingOnce(seconds: Double, seeds: Int) -> Double {
        min(resting(seeds: seeds), max(0, seconds) * growthPerSecond(seeds: seeds))
    }

    public static var reach: Double { reach() }
    public static var resting: Double { resting() }

    public static func at(growth: Double, seeds: Int = seedCount, startsEmpty: Bool = false, onLight: Bool = false) -> [SunflowerSeed] {
        let count = Double(seeds)
        let spacing = discRadius / count.squareRoot()
        let seedScale = seedScale(seeds)
        let newest = growth.rounded(.down)
        return (0..<(seeds + 2)).compactMap { (slot: Int) -> SunflowerSeed? in
            let order = newest - Double(slot)
            let age = growth - order
            guard age >= 0, age <= count, !startsEmpty || order >= 0 else { return nil }
            let share = age / count
            let distance = spacing * age.squareRoot()
            let angle = order * goldenAngle
            let born = clamp(age / birthSeconds)
            let color = share < newestShare
                ? (onLight ? newSeedOnLight : newSeedOnDark)
                : (onLight ? seedOnLight : seedOnDark)
            return SunflowerSeed(
                x: center + distance * cos(angle),
                y: center + distance * sin(angle),
                radius: (smallestSeed + seedGrowth * share.squareRoot()) * seedScale * born,
                red: color.0 / 255,
                green: color.1 / 255,
                blue: color.2 / 255,
                opacity: clamp((count - age) / fadeSeeds)
            )
        }
    }

    static func clamp(_ value: Double) -> Double { max(0, min(1, value)) }
}
