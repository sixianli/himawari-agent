import Foundation

public struct HealthFallbackStatus: Codable, Sendable, Equatable {
    public let switchedOn: Bool
    public let asOf: String?

    public init(switchedOn: Bool, asOf: String?) {
        self.switchedOn = switchedOn
        self.asOf = asOf
    }
}

public enum HealthFallbackFigure: Codable, Sendable, Equatable {
    case value(Double, unit: String)
    case label(String)

    private enum Key: String, CodingKey {
        case value, unit, label
    }

    public init(_ entry: HealthEntry) {
        switch entry.amount {
        case let .number(value, unit): self = .value((value * 1000).rounded() / 1000, unit: unit)
        case let .named(names): self = .label(names.joined(separator: ", "))
        }
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        if let label = try values.decodeIfPresent(String.self, forKey: .label) {
            self = .label(label)
        } else {
            self = .value(try values.decode(Double.self, forKey: .value), unit: try values.decode(String.self, forKey: .unit))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        switch self {
        case let .value(value, unit):
            try values.encode(value, forKey: .value)
            try values.encode(unit, forKey: .unit)
        case let .label(label):
            try values.encode(label, forKey: .label)
        }
    }
}

public struct HealthFallbackDay: Codable, Sendable, Equatable {
    public let day: String
    public let figures: [String: HealthFallbackFigure]

    public init(day: String, figures: [String: HealthFallbackFigure]) {
        self.day = day
        self.figures = figures
    }

    public init(_ day: HealthDay) {
        self.init(day: day.day, figures: Dictionary(uniqueKeysWithValues: day.entries.map { ($0.kind, HealthFallbackFigure($0)) }))
    }
}

public protocol HealthFallbackTransport: Sendable {
    func saveHealthFallback(readAt: Date, days: [HealthFallbackDay]) async throws -> HealthFallbackStatus
    func switchOffHealthFallback() async throws -> HealthFallbackStatus
    func deleteHealthFallback() async throws
}

extension DeviceAPI: HealthFallbackTransport {
    public func saveHealthFallback(readAt: Date, days: [HealthFallbackDay]) async throws -> HealthFallbackStatus {
        struct Body: Encodable {
            let switchedOn = true
            let readAt: String
            let days: [HealthFallbackDay]
        }
        return try await healthFallback(Body(readAt: DeviceActionTime.stamp(readAt), days: days))
    }

    public func switchOffHealthFallback() async throws -> HealthFallbackStatus {
        struct Body: Encodable { let switchedOn = false }
        return try await healthFallback(Body())
    }

    public func deleteHealthFallback() async throws {
        _ = try await http.send(DeviceRequest(method: "POST", path: "health/fallback/delete", body: Data("{}".utf8)))
    }

    private func healthFallback(_ body: some Encodable) async throws -> HealthFallbackStatus {
        let data = try await http.send(DeviceRequest(method: "POST", path: "health/fallback", body: try JSONEncoder().encode(body)))
        return try decode(HealthFallbackStatus.self, data)
    }
}

public actor HealthFallbackSync {
    static let name = "health-fallback-sent"
    static let toldOffName = "health-fallback-told-off"
    public static let daysPerRequest = 10

    private let store: LocalStore
    private let transport: HealthFallbackTransport
    private let switches: SenseSwitches
    private var last: Task<Void, Error>?

    public init(store: LocalStore, transport: HealthFallbackTransport) {
        self.store = store
        self.transport = transport
        switches = SenseSwitches(store: store)
    }

    public func save(_ days: [HealthDay], readAt: Date) async throws {
        try await afterEarlierRequests { try await self.send(days, readAt: readAt) }
    }

    public func tellSwitchedOff() async throws {
        try await afterEarlierRequests { try await self.sendSwitchedOff() }
    }

    public func delete() async throws {
        try await afterEarlierRequests { try await self.sendDelete() }
    }

    private func afterEarlierRequests(_ work: @escaping @Sendable () async throws -> Void) async throws {
        let earlier = last
        let task = Task {
            _ = await earlier?.result
            try await work()
        }
        last = task
        try await task.value
    }

    private var isOn: Bool { switches.state(.health).on }

    private func send(_ days: [HealthDay], readAt: Date) async throws {
        guard isOn else { return }
        try store.write(Self.toldOffName, nil)
        let read = days.map(HealthFallbackDay.init)
        let kept = Set(read.map(\.day))
        var sent = sentDays().filter { kept.contains($0.key) }
        let changed = read.enumerated().filter { index, day in
            let digest = Self.digest(day)
            return index == 0 || (sent[day.day] ?? Self.digest(HealthFallbackDay(day: day.day, figures: [:]))) != digest
        }.map(\.element)
        for start in stride(from: 0, to: changed.count, by: Self.daysPerRequest).reversed() {
            guard isOn else { return }
            let batch = Array(changed[start ..< min(start + Self.daysPerRequest, changed.count)])
            _ = try await transport.saveHealthFallback(readAt: readAt, days: batch)
            for day in batch { sent[day.day] = Self.digest(day) }
            try store.write(Self.name, try JSONEncoder().encode(sent))
        }
    }

    private func sendSwitchedOff() async throws {
        let state = switches.state(.health)
        guard !state.on, state.introSeen, !store.contains(Self.toldOffName) else { return }
        _ = try await transport.switchOffHealthFallback()
        try store.write(Self.toldOffName, Data("1".utf8))
    }

    private func sendDelete() async throws {
        try await transport.deleteHealthFallback()
        try store.write(Self.name, nil)
    }

    private func sentDays() -> [String: String] {
        store.read(Self.name).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
    }

    static func digest(_ day: HealthFallbackDay) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return Hashing.sha256((try? encoder.encode(day)) ?? Data()).base64EncodedString()
    }
}
