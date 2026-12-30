#if DEBUG
import Foundation
import HimawariCore

public enum DemoSensesScene: Int, CaseIterable, Sendable {
    case overview = 1
    case intro
    case systemPrompt
    case detail
    case denied
    case calendarOff
    case health
    case healthOff
    case healthPermission
    case calendarIntro
    case photos
}

@MainActor
public final class DemoSensesService: SensesService {
    private var authorizations: [SenseItem: SenseAuthorization]
    private let prompt: SenseCollector?
    private let now: Date
    public let deviceId: String? = "demo-iphone"
    public let operations: Set<String> = [SenseOperation.deleteRecords, SenseOperation.readPlaces, SenseOperation.readPlaceDays, SenseOperation.namePlace]
    public let server: SenseServerView? = SenseServerView(
        state: "active",
        enabledSenses: Set(SenseItem.allCases.compactMap(\.serverSense)),
        knownTypes: nil
    )

    private var placeNames: [String: String] = [:]
    private var deletedPlaces: Set<String> = []
    public let healthFallbackDays: Int? = 30
    private var healthSwitchedOn: Bool
    private var healthCopyAsOf: Date?

    init(authorizations: [SenseItem: SenseAuthorization], prompt: SenseCollector?, now: Date, healthSwitchedOn: Bool = true) {
        self.authorizations = authorizations
        self.prompt = prompt
        self.now = now
        self.healthSwitchedOn = healthSwitchedOn
        healthCopyAsOf = now
    }

    public static func scene(_ scene: DemoSensesScene, now: Date = Date()) -> (model: SensesModel, opening: SenseItem?, opensAutomatically: Bool) {
        let store = MemoryLocalStore()
        let switches = SenseSwitches(store: store)
        var authorizations: [SenseItem: SenseAuthorization] = [
            .location: .allowed, .calendar: .allowed, .health: .allowed,
            .contacts: .notAsked, .photos: .denied, .clipboard: .allowed,
        ]
        let on: Set<SenseItem>
        var opening: SenseItem?
        var prompt: SenseCollector?
        switch scene {
        case .overview, .detail:
            on = [.location, .calendar, .health, .photos]
            if scene == .detail { opening = .location }
        case .intro, .systemPrompt:
            on = [.calendar, .health, .photos]
            authorizations[.location] = .notAsked
            opening = .location
            #if os(iOS)
            if scene == .systemPrompt { prompt = LocationCollector() }
            #endif
        case .denied:
            on = [.location, .calendar, .health, .photos]
            opening = .photos
        case .calendarOff:
            on = [.location, .health, .photos]
            opening = .calendar
        case .calendarIntro:
            on = [.location, .health, .photos]
            opening = .calendar
        case .health:
            on = [.location, .calendar, .health, .photos]
            opening = .health
        case .photos:
            on = [.location, .calendar, .health, .photos]
            authorizations[.photos] = .allowed
            opening = .photos
        case .healthOff:
            on = [.location, .calendar, .photos]
            opening = .health
        case .healthPermission:
            on = [.location, .calendar, .photos]
            authorizations[.health] = .notAsked
            opening = .health
            #if os(iOS)
            prompt = HealthCollector()
            #endif
        }
        for item in SenseItem.allCases {
            let seen = on.contains(item) || item == .clipboard || (scene == .calendarOff && item == .calendar) || (scene == .healthOff && item == .health)
            try? switches.update(item) {
                $0.on = on.contains(item)
                $0.introSeen = seen
            }
        }
        let service = DemoSensesService(authorizations: authorizations, prompt: prompt, now: now, healthSwitchedOn: on.contains(.health))
        return (SensesModel(service: service, store: store), opening, scene == .systemPrompt || scene == .healthPermission)
    }

    public func configuredRetention(_ key: String) -> Int? { key == "track" ? 90 : nil }

    public func authorization(_ item: SenseItem) async -> SenseAuthorization {
        authorizations[item] ?? .notAsked
    }

    public func requestAuthorization(_ item: SenseItem) async -> SenseAuthorization {
        if let prompt, prompt.item == item {
            authorizations[item] = await prompt.requestAuthorization()
        } else if authorizations[item] == .notAsked {
            authorizations[item] = .allowed
        }
        return authorizations[item] ?? .notAsked
    }

    public func alwaysAllowed(_ item: SenseItem) -> Bool? { item == .location ? false : nil }

    public func requestAlways(_ item: SenseItem) async -> Bool { false }

    public func photoReading() async -> PhotoReadingStatus? { .readBackTo(now.addingTimeInterval(-240 * 86_400)) }

    public func start(_ item: SenseItem) {}

    public func stop(_ item: SenseItem) async {}

    public func status() async throws -> PerceptionStatusSnapshot {
        try Self.decode([
            "state": "active", "pausedUntil": nil, "senses": ["location", "body", "vision"], "day": Self.dayString(now),
            "todayCount": 3, "availableSenses": ["hearing", "location", "body", "vision", "reading", "surroundings", "presence"],
            "retention": [["key": "track", "days": 90, "defaultDays": 90], ["key": "surroundings", "days": 30, "defaultDays": 30]],
            "revision": 4,
        ])
    }

    public func day(_ item: SenseItem) async throws -> PerceptionDaySnapshot {
        let rows: [[String: Any?]] = item == .clipboard ? [clipboard("perception:demo-clipboard-000001", at: (9, 12), text: L.text("demo.clipboard"))] : []
        return try Self.decode(["day": Self.dayString(now), "total": rows.count, "rows": rows, "nextCursor": nil])
    }

    public func places(day: String?) async throws -> DayPlacesSnapshot {
        let today = Self.dayString(now)
        let asked = day ?? today
        let visits: [DemoVisit] = asked == today ? DemoVisit.today : DemoVisit.earlier[Self.daysBetween(asked, today)] ?? []
        let shown = visits.filter { !deletedPlaces.contains($0.id + asked) }
        return try Self.decode([
            "day": asked,
            "places": shown.map { $0.view(on: asked, named: placeNames[$0.id]) },
            "route": shown.count > 1 ? shown.map { ["latitude": $0.latitude, "longitude": $0.longitude] } : [],
        ])
    }

    public func placeDays(before: String?) async throws -> PlaceDaysSnapshot {
        let today = Self.dayString(now)
        let days: [[String: Any]] = DemoVisit.earlier.keys.sorted().compactMap { ago in
            guard let day = PerceptionTime.shift(day: today, by: -ago) else { return nil }
            let left = (DemoVisit.earlier[ago] ?? []).filter { !deletedPlaces.contains($0.id + day) }.count
            return left == 0 ? nil : ["day": day, "places": left]
        }
        return try Self.decode(["days": before == nil ? days : [], "nextBefore": nil])
    }

    public func namePlace(_ recordIds: [String], name: String?) async throws {
        for id in recordIds { placeNames[DemoVisit.id(of: id)] = name }
    }

    public func look(at spot: PlaceSpot) async -> PlaceOnMap? {
        PlaceOnMap(address: L.text("demo.address"), timeZone: nil)
    }

    private static func daysBetween(_ day: String, _ today: String) -> Int {
        guard let from = PerceptionTime.noon(day), let to = PerceptionTime.noon(today) else { return 0 }
        return Int((to.timeIntervalSince(from) / 86_400).rounded())
    }

    public func health() async throws -> HealthOverviewSnapshot {
        let iso = ISO8601DateFormatter()
        return try Self.decode([
            "fallback": ["switchedOn": healthSwitchedOn, "asOf": healthCopyAsOf.map(iso.string) ?? NSNull(), "keptDays": healthFallbackDays ?? 0] as [String: Any],
            "uses": [
                Self.use("run:12", message: "q2", words: L.text("demo.healthUsedAsked"), at: iso.string(from: time((9, 21)))),
                Self.use("run:gone", message: "gone", words: L.text("demo.healthUsedGone"), at: iso.string(from: time((21, 5), daysAgo: 3))),
                Self.use("run:quiet", message: nil, words: nil, at: iso.string(from: time((7, 30), daysAgo: 5))),
            ].map { $0.mapValues { $0 ?? NSNull() } },
        ])
    }

    static let demoHealthDays = 45

    public func readHealth(skipping skipped: Int, count: Int) async throws -> HealthPhoneReading {
        let days = (skipped ..< min(skipped + count, Self.demoHealthDays)).map(healthDay)
        return HealthPhoneReading(readAt: now, days: days, hasEarlier: skipped + count < Self.demoHealthDays)
    }

    public func shareHealth(_ reading: HealthPhoneReading) async {
        healthSwitchedOn = true
        healthCopyAsOf = reading.readAt
    }

    public func switchOffHealth() async { healthSwitchedOn = false }

    public func deleteHealthFallback() async throws { healthCopyAsOf = nil }

    private func healthDay(_ ago: Int) -> HealthDay {
        let wave = Double(ago * 37 % 11)
        func number(_ kind: String, _ value: Double, _ unit: String, _ at: (Int, Int)) -> HealthEntry {
            HealthEntry(kind: kind, amount: .number(value, unit: unit), at: ago == 0 ? time(at) : nil)
        }
        var entries = [
            number(HealthCatalog.sleep, 385 + wave * 12, HealthFigures.minutes, (7, 2)),
            number(HealthCatalog.steps, ago == 0 ? 3204 : 3100 + wave * 610, "count", (9, 20)),
            number("activeEnergyBurned", ago == 0 ? 148 : 240 + wave * 21, "kcal", (9, 20)),
            number("heartRate", 66 + wave, "count/min", (9, 18)),
            number("restingHeartRate", 56 + wave / 2, "count/min", (6, 40)),
            number("oxygenSaturation", 97, "%", (6, 52)),
        ]
        if ago % 3 == 0 {
            entries.append(HealthEntry(kind: HealthCatalog.workout, amount: .number(20 + wave, unit: HealthFigures.minutes), names: ["walking"], at: ago == 0 ? time((8, 10)) : nil))
        }
        if ago < 3 { entries.append(HealthEntry(kind: "headache", amount: .named([ago == 1 ? "moderate" : "mild"]), at: ago == 0 ? time((8, 45)) : nil)) }
        return HealthDay(day: Self.dayString(time((12, 0), daysAgo: ago)), entries: entries)
    }

    private static func use(_ runId: String, message: String?, words: String?, at: String) -> [String: Any?] {
        ["runId": runId, "threadId": "thread-device-0000000000000000000000000000000a", "messageId": message, "words": words, "usedAt": at]
    }

    private func time(_ clock: (Int, Int), daysAgo: Int = 0) -> Date {
        let day = Calendar.current.date(byAdding: .day, value: -daysAgo, to: now) ?? now
        return Calendar.current.date(bySettingHour: clock.0, minute: clock.1, second: 0, of: day) ?? day
    }

    public func setSense(_ sense: String, enabled: Bool, revision: Int, reason: String) async throws {}

    public func refreshServer() async {}

    public func setRetention(key: String, days: Int?, revision: Int, reason: String) async throws {}

    public func deleteRecords(_ item: SenseItem, reason: String) async throws -> PerceptionDeletionSnapshot {
        try Self.deletion(records: 3)
    }

    public func dayPage(_ day: String?, cursor: String?) async throws -> PerceptionDaySnapshot {
        let today = Self.dayString(now)
        let yesterday = PerceptionTime.shift(day: today, by: -1)
        let asked = day ?? today
        var rows: [[String: Any?]] = []
        var total = 0
        if asked == today {
            rows = [
                episode("episode:00000000000000000000000000000003", from: (14, 5), to: (14, 40), senses: ["location", "body"], count: 4, preview: L.text("demo.lunch")),
                episode("episode:00000000000000000000000000000002", from: (10, 0), to: (10, 45), senses: ["hearing"], count: 1, summary: L.text("demo.meeting")),
                clipboard("perception:demo-clipboard-000001", at: (9, 12), text: L.text("demo.clipboard")),
            ]
            total = 6
        } else if asked == yesterday {
            rows = [episode("episode:00000000000000000000000000000001", from: (19, 30), to: (20, 10), senses: ["hearing", "location"], count: 3, summary: L.text("demo.dinner"), daysAgo: 1)]
            total = 3
        } else if asked == PerceptionTime.shift(day: today, by: -3) {
            total = 2
        }
        return try Self.decode(["day": day ?? today, "total": total, "rows": rows, "nextCursor": nil])
    }

    public func episode(_ episodeId: String, cursor: String?) async throws -> PerceptionEpisodeSnapshot {
        let view = episode(episodeId, from: (10, 0), to: (10, 45), senses: ["hearing", "location"], count: 2, summary: L.text("demo.meeting"))["episode"] ?? nil
        let records: [[String: Any?]] = [
            record("perception:demo-heard-0000000001", type: "hearing.utterance", sense: "hearing", at: (10, 3), text: L.text("demo.heard")),
            record("perception:demo-place-0000000001", type: "location.visit", sense: "location", at: (10, 0), text: nil, place: L.text("demo.office")),
        ]
        return try Self.decode(["episode": view, "records": records, "nextCursor": nil])
    }

    public func delete(_ target: PerceptionDeletionTarget, reason: String) async throws -> PerceptionDeletionSnapshot {
        if case let .records(ids) = target { deletedPlaces.formUnion(ids) }
        return try Self.deletion(records: 1)
    }

    static func deletion(records: Int) throws -> PerceptionDeletionSnapshot {
        let counts: [String: Any] = ["records": records, "trackPoints": 0, "media": 0]
        return try decode(["planId": "demo", "status": "verified", "plan": counts, "deleted": counts, "pendingPayloads": 0, "deletionRevision": 1])
    }

    private func episode(_ id: String, from start: (Int, Int), to end: (Int, Int), senses: [String], count: Int, summary: String? = nil, preview: String? = nil, daysAgo: Int = 0) -> [String: Any?] {
        let started = time(start, daysAgo: daysAgo)
        let view: [String: Any?] = [
            "id": id, "startedAt": ISO8601DateFormatter().string(from: started), "endedAt": ISO8601DateFormatter().string(from: time(end, daysAgo: daysAgo)),
            "recordCount": count, "senses": senses, "types": [String](), "preview": preview, "summary": summary,
        ]
        return ["kind": "episode", "at": ISO8601DateFormatter().string(from: started), "episode": view.mapValues { $0 ?? NSNull() }, "record": nil]
    }

    private func clipboard(_ id: String, at clock: (Int, Int), text: String) -> [String: Any?] {
        let row = record(id, type: "clipboard.item", sense: "reading", at: clock, text: text)
        return ["kind": "record", "at": row["occurredAt"] ?? nil, "episode": nil, "record": row.mapValues { $0 ?? NSNull() }]
    }

    private func record(_ id: String, type: String, sense: String, at clock: (Int, Int), text: String?, place: String? = nil) -> [String: Any?] {
        [
            "id": id, "type": type, "sense": sense, "occurredAt": ISO8601DateFormatter().string(from: time(clock)),
            "deviceId": "demo-iphone", "text": text, "textTruncated": false,
            "evidence": place.map { [["name": "placeName", "value": $0]] } ?? [[String: String]](),
        ]
    }

    public func mirrorCount(_ item: SenseItem) async -> Int? {
        switch item {
        case .calendar: 128
        case .contacts: 0
        default: nil
        }
    }

    public func clearMirror(_ item: SenseItem) async throws {}

    static func dayString(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    static func decode<T: Decodable>(_ object: [String: Any?]) throws -> T {
        let data = try JSONSerialization.data(withJSONObject: object.mapValues { $0 ?? NSNull() })
        return try JSONDecoder().decode(T.self, from: data)
    }
}

private struct DemoVisit {
    let id: String
    let place: String
    let latitude: Double
    let longitude: Double
    let zone: String
    let from: String
    let until: String?

    static let today = [
        DemoVisit(id: "station", place: "demo.station", latitude: 34.7025, longitude: 135.4959, zone: "Asia/Tokyo", from: "06:10", until: "06:25"),
        DemoVisit(id: "airport", place: "demo.airport", latitude: 34.4347, longitude: 135.2440, zone: "Asia/Tokyo", from: "07:20", until: nil),
        DemoVisit(id: "landing", place: "demo.landing", latitude: 25.0777, longitude: 121.2328, zone: "Asia/Taipei", from: "10:50", until: "11:20"),
        DemoVisit(id: "tower", place: "demo.tower", latitude: 25.0339, longitude: 121.5645, zone: "Asia/Taipei", from: "12:10", until: "13:05"),
    ]

    static let earlier = [
        1: [
            DemoVisit(id: "station", place: "demo.station", latitude: 34.7025, longitude: 135.4959, zone: "Asia/Tokyo", from: "09:05", until: "09:30"),
            DemoVisit(id: "castle", place: "demo.castle", latitude: 34.6873, longitude: 135.5262, zone: "Asia/Tokyo", from: "10:00", until: "11:40"),
        ],
        3: [DemoVisit(id: "castle", place: "demo.castle", latitude: 34.6873, longitude: 135.5262, zone: "Asia/Tokyo", from: "14:00", until: "15:10")],
        20: [DemoVisit(id: "station", place: "demo.station", latitude: 34.7025, longitude: 135.4959, zone: "Asia/Tokyo", from: "18:20", until: "18:45")],
    ]

    static func id(of recordId: String) -> String {
        String(recordId.dropLast("2026-01-01".count))
    }

    func view(on day: String, named: String?) -> [String: Any] {
        [
            "recordIds": [id + day],
            "name": named ?? L.text(place),
            "renamed": named != nil,
            "latitude": latitude,
            "longitude": longitude,
            "accuracyMeters": 35,
            "arrivedAt": moment(day, from) ?? NSNull(),
            "departedAt": until.flatMap { moment(day, $0) } ?? NSNull(),
            "timeZone": zone,
        ]
    }

    private func moment(_ day: String, _ clock: String) -> String? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: zone)
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        return formatter.date(from: day + " " + clock).map { ISO8601DateFormatter().string(from: $0) }
    }
}
#endif
