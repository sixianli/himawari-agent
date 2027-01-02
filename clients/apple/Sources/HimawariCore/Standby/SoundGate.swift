import Foundation

public struct SoundGate: Sendable {
    static let louderThanRoom: Float = 2
    static let quietest: Float = 2e-5
    static let risePerFrame: Float = 1.0025
    static let staysOpenFrames = 120
    static let opensAfterFrames = 2

    private var room: Float?
    private var loud = 0
    private var open = 0

    public init() {}

    public var isOpen: Bool { open > 0 }

    public mutating func hear(_ energy: [Float]) {
        let level = energy.reduce(0, +)
        let quiet = min((room ?? level) * Self.risePerFrame, max(level, Self.quietest))
        room = quiet
        loud = level > max(quiet, Self.quietest) * Self.louderThanRoom ? loud + 1 : 0
        if loud >= Self.opensAfterFrames {
            open = Self.staysOpenFrames
        } else if open > 0 {
            open -= 1
        }
    }
}
