import Foundation

public struct LocationReading: Sendable, Equatable {
    public let latitude: Double
    public let longitude: Double
    public let accuracyMeters: Double
    public let at: Date

    public init(latitude: Double, longitude: Double, accuracyMeters: Double, at: Date) {
        self.latitude = latitude
        self.longitude = longitude
        self.accuracyMeters = accuracyMeters
        self.at = at
    }
}

public struct LocationPatience: Sendable {
    public static let locateSeconds = 8
    public static let addressSeconds = 3
    public static let standard = LocationPatience(limit: .seconds(locateSeconds))

    public let limit: Duration
    public let freshWithin: TimeInterval
    public let usableWithin: TimeInterval
    public let closeEnoughMeters: Double

    public init(limit: Duration, freshWithin: TimeInterval = 60, usableWithin: TimeInterval = 600, closeEnoughMeters: Double = 100) {
        self.limit = limit
        self.freshWithin = freshWithin
        self.usableWithin = usableWithin
        self.closeEnoughMeters = closeEnoughMeters
    }

    func usable(_ reading: LocationReading, now: Date) -> Bool {
        reading.accuracyMeters >= 0 && now.timeIntervalSince(reading.at) <= usableWithin
    }

    func settles(_ reading: LocationReading, precise: Bool, now: Date) -> Bool {
        reading.accuracyMeters >= 0
            && now.timeIntervalSince(reading.at) <= freshWithin
            && (!precise || reading.accuracyMeters <= closeEnoughMeters)
    }

    func better(_ first: LocationReading, _ second: LocationReading, now: Date) -> LocationReading {
        let fresh = [first, second].filter { now.timeIntervalSince($0.at) <= freshWithin }
        if fresh.count == 1 { return fresh[0] }
        if fresh.isEmpty { return first.at >= second.at ? first : second }
        return first.accuracyMeters <= second.accuracyMeters ? first : second
    }

    public func best(
        from readings: AsyncStream<LocationReading>,
        precise: Bool,
        now: @escaping @Sendable () -> Date = Date.init
    ) async -> LocationReading? {
        let kept = KeptReading()
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                for await reading in readings where usable(reading, now: now()) {
                    if let earlier = await kept.reading {
                        await kept.keep(better(earlier, reading, now: now()))
                    } else {
                        await kept.keep(reading)
                    }
                    if settles(reading, precise: precise, now: now()) { return }
                }
            }
            group.addTask { try? await Task.sleep(for: limit) }
            await group.next()
            group.cancelAll()
        }
        return await kept.reading
    }
}

private actor KeptReading {
    private(set) var reading: LocationReading?

    func keep(_ reading: LocationReading) {
        self.reading = reading
    }
}
