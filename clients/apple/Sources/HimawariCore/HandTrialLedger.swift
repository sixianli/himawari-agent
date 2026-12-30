import Foundation

public struct HandTrialLedger: Codable, Equatable, Sendable {
    public static let clickGoal = 30
    public static let hitsNeeded = 29
    public static let pictureLimit: TimeInterval = 4

    public enum Landing: String, Codable, Sendable {
        case onTarget
        case offTarget
        case notFelt
    }

    public enum Pasting: String, Codable, Sendable {
        case same
        case different
        case nothing
    }

    public struct Click: Codable, Equatable, Sendable {
        public let landing: Landing
        public let usedOldPicture: Bool
        public let toServer: TimeInterval?
        public let moving: TimeInterval
        public let offBy: Double?

        public init(landing: Landing, usedOldPicture: Bool, toServer: TimeInterval?, moving: TimeInterval, offBy: Double?) {
            self.landing = landing
            self.usedOldPicture = usedOldPicture
            self.toServer = toServer
            self.moving = moving
            self.offBy = offBy
        }
    }

    public enum Ending: Codable, Equatable, Sendable {
        case finished
        case stoppedByOwner
        case ownerTouched
        case stopped(String)
    }

    public enum Line: CaseIterable, Sendable {
        case hits
        case speed
        case oldPictures
        case pasting
    }

    public let startedAt: Date
    public let pasteGoal: Int
    public private(set) var clicks: [Click] = []
    public private(set) var pastes: [Pasting] = []
    public private(set) var step: Int?
    public private(set) var calibrationError: Double?
    public private(set) var picturesWithoutTime = 0
    public private(set) var longestPictureDelay: TimeInterval?
    public private(set) var longestPictureGap: TimeInterval?
    public private(set) var ending: Ending?
    public let batteryAtStart: Int?
    public private(set) var batteryAtEnd: Int?

    public init(startedAt: Date, pasteGoal: Int, battery: Int? = nil) {
        self.startedAt = startedAt
        batteryAtStart = battery
        self.pasteGoal = pasteGoal
    }

    public var hits: Int { clicks.count { $0.landing == .onTarget } }
    public var oldPictures: Int { clicks.count { $0.usedOldPicture } }
    public var slow: Int { clicks.count { ($0.toServer ?? .infinity) > Self.pictureLimit } }
    public var samePastes: Int { pastes.count { $0 == .same } }

    public mutating func calibrated(step: Int, error: Double) {
        self.step = step
        calibrationError = error
    }

    public mutating func clicked(_ click: Click) {
        guard ending == nil else { return }
        clicks.append(click)
    }

    public mutating func pasted(_ pasting: Pasting) {
        guard ending == nil else { return }
        pastes.append(pasting)
    }

    public mutating func pictureHadNoTime() { picturesWithoutTime += 1 }

    public mutating func picturesCame(latest delay: TimeInterval, apart gap: TimeInterval) {
        longestPictureDelay = delay
        longestPictureGap = gap
    }

    public mutating func end(_ ending: Ending, battery: Int? = nil) {
        guard self.ending == nil else { return }
        batteryAtEnd = battery
        self.ending = ending
    }

    public func passed(_ line: Line) -> Bool? {
        let clicked = clicks.count >= Self.clickGoal
        switch line {
        case .hits:
            if clicks.count - hits > Self.clickGoal - Self.hitsNeeded { return false }
            return clicked ? true : nil
        case .speed:
            if slow > 0 { return false }
            return clicked ? true : nil
        case .oldPictures:
            if oldPictures > 0 { return false }
            return clicked ? true : nil
        case .pasting:
            if samePastes < pastes.count { return false }
            return pastes.count >= pasteGoal ? true : nil
        }
    }

    public var verdict: Bool? {
        let lines = Line.allCases.map(passed)
        if lines.contains(false) { return false }
        return lines.contains(nil) ? nil : true
    }

    public static func percentile(_ percentile: Double, of values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        let sorted = values.sorted()
        let rank = Int((percentile / 100 * Double(sorted.count)).rounded(.up))
        return sorted[min(max(rank, 1), sorted.count) - 1]
    }
}
