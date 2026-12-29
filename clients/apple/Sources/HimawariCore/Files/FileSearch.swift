import Foundation

public struct FileQuestion: Sendable, Equatable {
    public let words: [String]
    public let types: Set<String>
    public let from: Date?
    public let to: Date?
    public let folderId: String?
    public let skip: Int

    public init(_ args: DeviceActionArguments, in timeZone: TimeZone = .current) throws {
        words = (try args.optionalStrings("words") ?? []).filter { !PhotoSearch.folded($0).isEmpty }
        types = Set((try args.optionalStrings("types") ?? []).map(FileSearch.type).filter { !$0.isEmpty })
        from = try args.optionalLocalDate("from", in: timeZone)
        to = try args.optionalLocalDate("to", in: timeZone)?.addingTimeInterval(60)
        folderId = try args.optionalString("folderId").flatMap { $0.isEmpty ? nil : $0 }
        skip = max(try args.optionalInteger("skip") ?? 0, 0)
        guard (from ?? .distantPast) < (to ?? .distantFuture) else { throw DeviceActionFailure(.badArguments) }
    }

    func covers(_ file: ListedFile) -> Bool {
        guard types.isEmpty || types.contains(FileSearch.type(file.address.name)) else { return false }
        return file.changed >= from ?? .distantPast && file.changed < to ?? .distantFuture
    }
}

public struct FileMatch: Sendable, Equatable {
    public var words: [String] = []
    public var inName = 0

    public init(words: [String] = [], inName: Int = 0) {
        self.words = words
        self.inName = inName
    }
}

public enum FileSearch {
    static let excerptCharacters = 160

    static func type(_ name: String) -> String {
        let dotted = name.split(separator: ".", omittingEmptySubsequences: false)
        let ending = dotted.count > 1 ? dotted[dotted.count - 1] : Substring(name)
        return ending.lowercased().trimmingCharacters(in: .whitespaces)
    }

    static func named(_ words: [String], _ file: ListedFile) -> [String] {
        let name = PhotoSearch.folded(file.address.path)
        return words.filter { name.contains(PhotoSearch.folded($0)) }
    }

    static func order(_ files: [ListedFile], matches: [String: FileMatch]) -> [ListedFile] {
        files.filter { matches[$0.address.id].map { !$0.words.isEmpty } ?? false }.sorted { one, other in
            let left = matches[one.address.id] ?? FileMatch()
            let right = matches[other.address.id] ?? FileMatch()
            if left.words.count != right.words.count { return left.words.count > right.words.count }
            if left.inName != right.inName { return left.inName > right.inName }
            return newer(one, other)
        }
    }

    static func newer(_ one: ListedFile, _ other: ListedFile) -> Bool {
        one.changed == other.changed ? one.address.path < other.address.path : one.changed > other.changed
    }

    public static func excerpt(of text: String, around words: [String]) -> String? {
        let sought = words.map(PhotoSearch.folded).filter { !$0.isEmpty }
        let lines = text.split(whereSeparator: \.isNewline)
        var folded = ""
        var starts: [Int] = []
        for line in lines {
            starts.append(folded.utf8.count)
            folded += PhotoSearch.folded(String(line))
        }
        let places = sought.compactMap { folded.range(of: $0).map { folded.utf8.distance(from: folded.startIndex, to: $0.lowerBound) } }
        guard let place = places.min() else { return nil }
        let index = max((starts.firstIndex { $0 > place } ?? starts.count) - 1, 0)
        let around = lines[max(index - 1, 0) ... min(index + 2, lines.count - 1)]
        let before = index > 0 ? lines[index - 1].count + 1 : 0
        let near = before + characters(of: lines[index], reaching: place - starts[index])
        let joined = Array(around.joined(separator: " "))
        let start = max(min(near - excerptCharacters / 3, joined.count - excerptCharacters), 0)
        let shown = String(joined[start ..< min(start + excerptCharacters, joined.count)])
        return shown.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func characters(of line: Substring, reaching place: Int) -> Int {
        var used = 0
        for (index, character) in line.enumerated() {
            used += PhotoSearch.folded(String(character)).utf8.count
            if used > place { return index }
        }
        return line.count
    }
}
