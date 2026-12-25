import Foundation

struct AvatarStage: Sendable {
    struct Lamp: Sendable, Equatable {
        var power: Double
        var color: SIMD3<Double>
        var spot: SIMD3<Double>

        init(_ power: Double, _ color: UInt32, _ spot: SIMD3<Double> = SIMD3(0, 1, 0.2)) {
            self.power = power
            self.color = AvatarStage.open(AvatarRGB(color))
            self.spot = spot
        }
    }

    var sky: Lamp
    var ground: Lamp
    var key: Lamp
    var rim: Lamp
    var fill: Lamp
    var surroundings: Double
    var through: Double

    static let sceneKitDims = Double.pi / 2
    static let lumensPerUnit = 1000 / Double.pi * sceneKitDims
    static let hung: [KeyPath<AvatarStage, Lamp> & Sendable] = [\.overhead, \.key, \.rim, \.fill]
    static let castsShadows: KeyPath<AvatarStage, Lamp> & Sendable = \.key
    static let rimSpot = SIMD3(3, 2, -2.6)
    static let resting = AvatarStage(
        sky: Lamp(0.62, 0xFFF0C4), ground: Lamp(0.62, 0xA8480A), key: Lamp(2.7, 0xFFF2CC, SIMD3(-3.6, 4, 3.9)),
        rim: Lamp(2.4, 0xFFE2A8, SIMD3(3.2, 1.6, -2.4)), fill: Lamp(0.32, 0xFFC070, SIMD3(2.5, -1.5, 4)), surroundings: 0.28, through: 0
    )
    static let working = AvatarStage(
        sky: Lamp(0.72, 0xFFF3E0), ground: Lamp(0.72, 0x7A5230), key: Lamp(2.3, 0xFFF0D8, SIMD3(-2.6, 3.4, 5.2)),
        rim: Lamp(2.6, 0xFFD090, rimSpot), fill: Lamp(0.5, 0xFFE9CF, SIMD3(2.5, -1.5, 4)), surroundings: 0.34, through: 0.22
    )
    private static let lamps: [WritableKeyPath<AvatarStage, Lamp> & Sendable] = [\.sky, \.ground, \.key, \.rim, \.fill]

    static func at(_ amount: Double) -> AvatarStage {
        var stage = resting
        for path in lamps {
            let (from, to) = (resting[keyPath: path], working[keyPath: path])
            stage[keyPath: path].power = AvatarErrand.mix(from.power, to.power, amount)
            stage[keyPath: path].color = from.color + (to.color - from.color) * amount
            stage[keyPath: path].spot = from.spot + (to.spot - from.spot) * amount
        }
        stage.surroundings = AvatarErrand.mix(resting.surroundings, working.surroundings, amount)
        stage.through = AvatarErrand.mix(resting.through, working.through, amount)
        return stage
    }

    var ambient: Lamp {
        blended(sky.color * sky.power * 0.375 + ground.color * ground.power * 0.625)
    }

    var overhead: Lamp {
        let gap = (sky.color * sky.power - ground.color * ground.power) * 0.625
        return blended(SIMD3(max(0, gap.x), max(0, gap.y), max(0, gap.z)))
    }

    private func blended(_ light: SIMD3<Double>) -> Lamp {
        var lamp = sky
        lamp.power = max(0.0001, light.max())
        lamp.color = light / lamp.power
        return lamp
    }

    static func open(_ color: AvatarRGB) -> SIMD3<Double> {
        let linear = AvatarMesh.linear(color)
        return SIMD3(Double(linear.x), Double(linear.y), Double(linear.z))
    }

    static func shut(_ value: Double) -> Double {
        let v = min(1, max(0, value))
        return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1 / 2.4) - 0.055
    }

    static let brightest = 2.6
    static let roomSide = 24

    static func room(toward d: SIMD3<Double>) -> Double {
        let even = 0.958 + 0.7 * d.z + 0.705 * d.y + 0.135 * d.x
        return max(0, even + 0.108 * d.z * d.z + 0.848 * d.y * d.y - 0.952 * d.x * d.x)
    }

    static func wall(_ face: Int, across: Double, down: Double) -> SIMD3<Double> {
        let (a, b) = (across * 2 - 1, down * 2 - 1)
        let direction = switch face {
        case 0: SIMD3(1, -b, -a)
        case 1: SIMD3(-1, -b, a)
        case 2: SIMD3(a, 1, b)
        case 3: SIMD3(a, -1, -b)
        case 4: SIMD3(a, -b, 1)
        default: SIMD3(-a, -b, -1)
        }
        return direction / (direction * direction).sum().squareRoot()
    }
}
