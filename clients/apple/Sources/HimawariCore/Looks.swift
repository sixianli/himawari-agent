import Foundation
import Observation

public enum LookPicture: String, CaseIterable, Hashable, Sendable {
    case idle, blink, talk1, talk2, think, hold, listen, ask, cheer, sad, sleep
}

public struct HimawariLook: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: [String: String]
    public let pictures: [String: String]?
    public let madeAt: String?

    public init(id: String, name: [String: String], pictures: [String: String]?, madeAt: String? = nil) {
        self.id = id
        self.name = name
        self.pictures = pictures
        self.madeAt = madeAt
    }

    public var isMine: Bool { madeAt != nil }

    public func name(in language: String) -> String {
        name[String(language.prefix(2))] ?? name["en"] ?? id
    }

    func digest(_ picture: LookPicture) -> String? { pictures?[picture.rawValue] }
}

public struct LooksAnswer: Codable, Equatable, Sendable {
    public let current: String
    public let firstMeeting: Bool
    public let looks: [HimawariLook]
    public let making: LookMaking?

    public init(current: String, firstMeeting: Bool, looks: [HimawariLook], making: LookMaking? = nil) {
        self.current = current
        self.firstMeeting = firstMeeting
        self.looks = looks
        self.making = making
    }

    var chosen: HimawariLook? { looks.first { $0.id == current } }
}

public struct ShownLook: Hashable, Sendable {
    public static let sunflower = ShownLook(id: "sunflower", files: [:])

    public let id: String
    public let files: [LookPicture: URL]

    public init(id: String, files: [LookPicture: URL]) {
        self.id = id
        self.files = files
    }

    public func file(_ picture: LookPicture) -> URL? { files[picture] ?? files[.idle] }
}

public protocol LookSource: Sendable {
    func looks() async throws -> LooksAnswer
    func choose(look: String) async throws -> LooksAnswer
    func lookPicture(_ digest: String) async throws -> Data
    func make(lookFrom thing: Data) async throws -> FreshLook
    func delete(look: String) async throws -> LooksAnswer
}

extension DeviceAPI: LookSource {
    public func looks() async throws -> LooksAnswer {
        try decode(LooksAnswer.self, try await http.send(DeviceRequest(method: "GET", path: "looks")))
    }

    public func choose(look: String) async throws -> LooksAnswer {
        let body = try JSONEncoder().encode(["look": look])
        return try decode(LooksAnswer.self, try await http.send(DeviceRequest(method: "POST", path: "looks/choose", body: body)))
    }

    public func lookPicture(_ digest: String) async throws -> Data {
        try await http.send(DeviceRequest(method: "GET", path: "looks/pictures/\(digest)"))
    }

    public func make(lookFrom thing: Data) async throws -> FreshLook {
        let request = DeviceRequest(method: "POST", path: "looks/make", body: thing, contentType: "image/png", idleTimeout: LookMaking.longestWait)
        return try decode(FreshLook.self, try await http.send(request))
    }

    public func delete(look: String) async throws -> LooksAnswer {
        let body = try JSONEncoder().encode(["look": look])
        return try decode(LooksAnswer.self, try await http.send(DeviceRequest(method: "POST", path: "looks/delete", body: body)))
    }
}

public struct LookShelf: Sendable {
    private static let folder = "himawari-looks"
    private static let list = "looks.json"
    private static let agreed = "agreed.txt"

    private let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    public static func ofThisApp(_ bundle: Bundle = .main) -> LookShelf {
        let files = FileManager.default
        var base = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? files.temporaryDirectory
        #if !os(Linux)
        let group = (bundle.object(forInfoDictionaryKey: "HimawariAppGroup") as? String).flatMap { $0.isEmpty ? nil : $0 }
        base = group.flatMap { files.containerURL(forSecurityApplicationGroupIdentifier: $0) } ?? base
        #endif
        return LookShelf(directory: base.appendingPathComponent(folder, isDirectory: true))
    }

    func answer() -> LooksAnswer? {
        (try? Data(contentsOf: directory.appendingPathComponent(Self.list))).flatMap { try? JSONDecoder().decode(LooksAnswer.self, from: $0) }
    }

    var agreedCompany: String? {
        try? String(contentsOf: directory.appendingPathComponent(Self.agreed), encoding: .utf8)
    }

    func agree(to company: String) {
        try? write(Data(company.utf8), named: Self.agreed)
    }

    func keep(_ answer: LooksAnswer, and fresh: HimawariLook? = nil) {
        guard let data = try? JSONEncoder().encode(answer) else { return }
        try? write(data, named: Self.list)
        let wanted = Set((answer.looks + [fresh].compactMap { $0 }).flatMap { ($0.pictures ?? [:]).values })
        for file in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? [] {
            guard ![Self.list, Self.agreed].contains(file.lastPathComponent), !wanted.contains(file.deletingPathExtension().lastPathComponent) else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }

    func has(_ digest: String) -> Bool { file(digest).map { FileManager.default.fileExists(atPath: $0.path) } ?? false }

    func put(_ data: Data, digest: String) -> Bool {
        guard let file = file(digest), Hashing.sha256(data).map({ String(format: "%02x", $0) }).joined() == digest else { return false }
        return (try? write(data, named: file.lastPathComponent)) != nil
    }

    func shown(_ look: HimawariLook) -> ShownLook? {
        guard look.pictures != nil else { return ShownLook(id: look.id, files: [:]) }
        var files: [LookPicture: URL] = [:]
        for picture in LookPicture.allCases {
            guard let digest = look.digest(picture), has(digest), let file = file(digest) else { continue }
            files[picture] = file
        }
        return files[.idle] == nil ? nil : ShownLook(id: look.id, files: files)
    }

    public func shown() -> ShownLook { answer()?.chosen.flatMap(shown) ?? .sunflower }

    func forget() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func file(_ digest: String) -> URL? {
        guard digest.count == 64, digest.allSatisfy(\.isHexDigit) else { return nil }
        return directory.appendingPathComponent("\(digest).webp")
    }

    private func write(_ data: Data, named name: String) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try data.write(to: directory.appendingPathComponent(name), options: .atomic)
    }
}

@MainActor
@Observable
public final class Looks {
    public static let shared = Looks(shelf: .ofThisApp())

    public static var worn: ShownLook {
        Bundle.main.bundleURL.pathExtension == "appex" ? LookShelf.ofThisApp().shown() : shared.shown
    }

    public private(set) var listed: LooksAnswer?
    public private(set) var shown: ShownLook
    public private(set) var choosing: String?
    public private(set) var couldNotChange = false
    public private(set) var asksForAFirst = false
    private var pictures: [String: ShownLook] = [:]
    private var fresh: HimawariLook?

    @ObservationIgnored private let shelf: LookShelf
    @ObservationIgnored private var source: (any LookSource)?
    @ObservationIgnored private var confirmed: ShownLook
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private(set) var leaving: Task<Void, Never>?
    @ObservationIgnored private var sending: Task<LooksAnswer, any Error>?

    public init(shelf: LookShelf) {
        self.shelf = shelf
        let kept = shelf.answer()
        let worn = shelf.shown()
        listed = kept
        shown = worn
        confirmed = worn
        for look in kept?.looks ?? [] { pictures[look.id] = shelf.shown(look) }
    }

    public var current: String { choosing ?? listed?.current ?? ShownLook.sunflower.id }

    public func picture(of look: HimawariLook) -> ShownLook? { pictures[look.id] }

    public func connect(_ source: any LookSource) {
        self.source = source
    }

    public func forget() {
        turn += 1
        source = nil
        listed = nil
        pictures = [:]
        fresh = nil
        choosing = nil
        couldNotChange = false
        asksForAFirst = false
        shown = .sunflower
        confirmed = .sunflower
        shelf.forget()
    }

    public func refresh() async {
        guard let source, choosing == nil else { return }
        turn += 1
        let mine = turn
        guard let answer = try? await source.looks(), turn == mine else { return }
        await take(answer, from: source, turn: mine)
    }

    public func fetchEveryPicture() async {
        couldNotChange = false
        guard let source, let looks = listed?.looks else { return }
        for look in looks { await fetch(LookPicture.allCases, of: look, from: source) }
    }

    @discardableResult
    public func choose(_ look: HimawariLook) async -> Bool {
        guard let source else { return false }
        turn += 1
        let mine = turn
        choosing = look.id
        couldNotChange = false
        if let ready = pictures[look.id] { shown = ready }
        let earlier = sending
        let request = Task {
            _ = try? await earlier?.value
            return try await source.choose(look: look.id)
        }
        sending = request
        let answer = try? await request.value
        guard turn == mine else { return answer != nil }
        sending = nil
        choosing = nil
        guard let answer else {
            shown = confirmed
            couldNotChange = true
            return false
        }
        await take(answer, from: source, turn: mine)
        return true
    }

    public func chooseFirst(_ look: HimawariLook) async {
        let chosen = await choose(look)
        if chosen || look.id == ShownLook.sunflower.id { asksForAFirst = false }
    }

    public var making: LookMaking? { listed?.making }

    public var agreedToSend: Bool { making != nil && making?.company == shelf.agreedCompany }

    public func agreeToSend() {
        if let making { shelf.agree(to: making.company) }
    }

    public func bringToLife(_ thing: Data) async throws(LookProblem) -> LivingLook {
        guard let source else { throw .offline }
        do {
            let made = try await source.make(lookFrom: thing)
            guard !Task.isCancelled else {
                leave(made.look)
                throw CancellationError()
            }
            fresh = made.look
            for digest in Set((made.look.pictures ?? [:]).values) {
                _ = shelf.put(try await source.lookPicture(digest), digest: digest)
            }
            guard let ready = shelf.shown(made.look) else { throw LookProblem.notDrawn }
            pictures[made.look.id] = ready
            return LivingLook(look: made.look, shown: ready, frame: made.frame)
        } catch {
            throw LookProblem(error)
        }
    }

    public func leave(_ unkept: HimawariLook) {
        if fresh?.id == unkept.id { fresh = nil }
        pictures[unkept.id] = nil
        guard let source else { return }
        leaving = Task { _ = try? await source.delete(look: unkept.id) }
    }

    @discardableResult
    public func remove(_ look: HimawariLook) async -> Bool {
        guard let source, look.isMine else { return false }
        turn += 1
        let mine = turn
        couldNotChange = false
        guard let answer = try? await source.delete(look: look.id) else {
            couldNotChange = true
            return false
        }
        guard turn == mine else { return true }
        pictures[look.id] = nil
        await take(answer, from: source, turn: mine)
        return true
    }

    private func take(_ answer: LooksAnswer, from source: any LookSource, turn mine: Int) async {
        listed = answer
        asksForAFirst = answer.firstMeeting && answer.looks.count > 1
        for look in answer.looks { pictures[look.id] = shelf.shown(look) }
        guard let chosen = answer.chosen else { return }
        await fetch([.idle], of: chosen, from: source)
        guard turn == mine, wear(chosen, from: answer) else { return }
        await fetch(LookPicture.allCases, of: chosen, from: source)
        guard turn == mine, wear(chosen, from: answer) else { return }
        for look in answer.looks where look.id != chosen.id { await fetch([.idle], of: look, from: source) }
    }

    private func wear(_ look: HimawariLook, from answer: LooksAnswer) -> Bool {
        guard let ready = shelf.shown(look) else { return false }
        confirmed = ready
        shown = ready
        shelf.keep(answer, and: fresh)
        return true
    }

    private func fetch(_ wanted: [LookPicture], of look: HimawariLook, from source: any LookSource) async {
        let shelf = shelf
        let missing = Set(wanted.compactMap(look.digest)).filter { !shelf.has($0) }
        await withTaskGroup(of: Void.self) { group in
            for digest in missing {
                group.addTask {
                    guard let data = try? await source.lookPicture(digest) else { return }
                    _ = shelf.put(data, digest: digest)
                }
            }
        }
        guard listed?.looks.contains(look) == true else { return }
        pictures[look.id] = shelf.shown(look)
    }
}
