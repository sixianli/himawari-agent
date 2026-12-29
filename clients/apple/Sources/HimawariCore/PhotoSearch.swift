import Foundation

public enum PhotoKind: String, Sendable, Equatable {
    case photo
    case screenshot
    case video
}

public struct PhotoQuestion: Sendable, Equatable {
    public let from: Date?
    public let to: Date?
    public let near: String?
    public let words: [String]
    public let scenes: [String]
    public let kind: PhotoKind?
    public let skip: Int

    public init(_ args: DeviceActionArguments, in timeZone: TimeZone = .current) throws {
        from = try args.optionalLocalDate("from", in: timeZone)
        to = try args.optionalLocalDate("to", in: timeZone)?.addingTimeInterval(60)
        near = try args.optionalString("near").flatMap { $0.isEmpty ? nil : $0 }
        words = try args.optionalStrings("words") ?? []
        scenes = try args.optionalStrings("scenes") ?? []
        skip = max(try args.optionalInteger("skip") ?? 0, 0)
        let named = try args.optionalString("kind")
        kind = named.flatMap(PhotoKind.init(rawValue:))
        guard named == nil || kind != nil, (from ?? .distantPast) < (to ?? .distantFuture) else { throw DeviceActionFailure(.badArguments) }
    }

    public var looksInside: Bool { !words.isEmpty || !scenes.isEmpty }
}

public struct PhotoMatch: Sendable, Equatable {
    public var words: [String]
    public var scenes: [String: Double]

    public init(words: [String] = [], scenes: [String: Double] = [:]) {
        self.words = words
        self.scenes = scenes
    }

    public var score: Double { Double(words.count) + scenes.values.reduce(0, +) }
    public var sceneNames: [String] { scenes.sorted { $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value }.map(\.key) }
}

public struct PhotoMark: Sendable, Equatable {
    public let asset: String
    public let taken: Date?
    public let version: Double

    public init(asset: String, taken: Date?, version: Double) {
        self.asset = asset
        self.taken = taken
        self.version = version
    }
}

public struct PhotoReadingPlan: Sendable, Equatable {
    public let missing: [PhotoMark]
    public let changed: [PhotoMark]
    public let gone: [String]

    public init(newestFirst marks: [PhotoMark], read: [String: Double]) {
        missing = marks.filter { read[$0.asset] == nil }
        changed = marks.filter { mark in read[mark.asset].map { $0 != mark.version } ?? false }
        let present = Set(marks.map(\.asset))
        gone = read.keys.filter { !present.contains($0) }.sorted()
    }

    public func deleted(seesEverything: Bool) -> [String] { seesEverything ? gone : [] }
}

public enum PhotoReadingStatus: Sendable, Equatable {
    case notStarted
    case readBackTo(Date)
    case allRead

    public init(missing: Int, readBackTo: Date?) {
        if missing == 0 {
            self = .allRead
        } else if let readBackTo {
            self = .readBackTo(readBackTo)
        } else {
            self = .notStarted
        }
    }
}

public enum PhotoSearch {
    public static func folded(_ text: String) -> String {
        let plain = text.precomposedStringWithCompatibilityMapping.lowercased()
        return String(String.UnicodeScalarView(plain.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) }))
    }

    public static func order(newestFirst assets: [String], matches: [String: PhotoMatch]) -> [String] {
        let scores = matches.mapValues(\.score)
        let place = Dictionary(assets.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { first, _ in first })
        return assets.filter { scores[$0] != nil }.sorted { one, other in
            let left = scores[one, default: 0]
            let right = scores[other, default: 0]
            return left == right ? place[one, default: 0] < place[other, default: 0] : left > right
        }
    }

    public static func excerpt(_ text: String, around words: [String], limit: Int) -> String {
        let lines = text.split(whereSeparator: \.isNewline).map(String.init)
        let wanted = words.map(folded).filter { !$0.isEmpty }
        let hits = lines.indices.filter { index in
            let line = folded(lines[index])
            return wanted.contains { line.contains($0) }
        }
        guard !hits.isEmpty else { return TextBudget.scalarPrefix(lines.joined(separator: "\n"), limit: limit) }
        let near = Set(hits.flatMap { max($0 - 1, 0) ... min($0 + 1, lines.count - 1) }).sorted()
        return TextBudget.scalarPrefix(near.map { lines[$0] }.joined(separator: "\n"), limit: limit)
    }

    public static func scenes(_ asked: [String], in names: [String]) -> (known: [String], unknown: [String]) {
        let byKey = Dictionary(names.map { (sceneKey($0), $0) }, uniquingKeysWith: { first, _ in first })
        var known: [String] = []
        var unknown: [String] = []
        for scene in asked {
            guard let name = byKey[sceneKey(scene)] else {
                unknown.append(scene)
                continue
            }
            if !known.contains(name) { known.append(name) }
        }
        return (known, unknown)
    }

    private static func sceneKey(_ name: String) -> String {
        name.lowercased().replacingOccurrences(of: "_", with: " ").trimmingCharacters(in: .whitespaces)
    }

    public static func languages(_ supported: [String], preferred: [String]) -> [String] {
        let first = preferred.flatMap { wish in supported.filter { sameLanguage($0, wish) } }
        var seen = Set<String>()
        return (first + supported).filter { seen.insert($0).inserted }
    }

    private static func sameLanguage(_ one: String, _ other: String) -> Bool {
        let left = Locale.Language(identifier: one)
        let right = Locale.Language(identifier: other)
        guard left.languageCode == right.languageCode else { return false }
        guard let script = left.script, let wished = right.script else { return true }
        return script == wished
    }
}
