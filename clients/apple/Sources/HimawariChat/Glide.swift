import Foundation

struct Glide: Equatable {
    static let seconds: Double = 0.35
    static let longestStep: Double = 1.0 / 30
    static let arrivedWithin: Double = 0.5
    static let arrivedBelowSpeed: Double = 20

    private(set) var position: Double
    private(set) var velocity: Double = 0

    init(from position: Double) {
        self.position = position
    }

    mutating func shift(by distance: Double) {
        position += distance
    }

    mutating func step(toward target: Double, seconds: Double) {
        let time = min(max(0, seconds), Self.longestStep)
        let pull = 2 * Double.pi / Self.seconds
        let away = position - target
        let push = velocity + pull * away
        let fading = exp(-pull * time)
        position = target + (away + push * time) * fading
        velocity = (velocity - pull * push * time) * fading
    }

    func hasArrived(at target: Double) -> Bool {
        abs(position - target) <= Self.arrivedWithin && abs(velocity) <= Self.arrivedBelowSpeed
    }
}
