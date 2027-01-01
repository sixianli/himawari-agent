import Foundation

public struct LookPhoto: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let data: Data
    public let width: Int
    public let height: Int

    public init(data: Data, width: Int, height: Int) {
        id = UUID()
        self.data = data
        self.width = width
        self.height = height
    }
}

public struct LookThing: Identifiable, Equatable, Sendable {
    public let id: Int
    public let left: Double
    public let top: Double
    public let width: Double
    public let height: Double

    public init(id: Int, left: Double, top: Double, width: Double, height: Double) {
        self.id = id
        self.left = left
        self.top = top
        self.width = width
        self.height = height
    }

    var size: Double { width * height }

    func holds(_ x: Double, _ y: Double) -> Bool {
        (left...(left + width)).contains(x) && (top...(top + height)).contains(y)
    }

    func distance(from x: Double, _ y: Double) -> Double {
        let aside = left + width / 2 - x
        let below = top + height / 2 - y
        return (aside * aside + below * below).squareRoot()
    }

    public static func at(_ x: Double, _ y: Double, in things: [LookThing]) -> LookThing? {
        things.filter { $0.holds(x, y) }.min { $0.size < $1.size }
    }

    public static func aimed(in things: [LookThing]) -> LookThing? {
        at(0.5, 0.5, in: things) ?? things.min { $0.distance(from: 0.5, 0.5) < $1.distance(from: 0.5, 0.5) }
    }
}

public struct LookCutOut: Equatable, Sendable {
    public let png: Data
    public let square: LookFrame

    public init(png: Data, square: LookFrame) {
        self.png = png
        self.square = square
    }
}

public protocol LookFinding: Sendable {
    func photo(_ data: Data, asSeen: Bool) async throws -> LookPhoto
    func things(in photo: LookPhoto) async throws -> [LookThing]
    func cut(_ thing: LookThing, from photo: LookPhoto) async throws -> LookCutOut
}
