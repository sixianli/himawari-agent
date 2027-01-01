import Foundation
import Testing
@testable import HimawariCore

final class LooksServer: LookSource, @unchecked Sendable {
    private let lock = NSLock()
    private var current = "sunflower"
    private(set) var asked: [String] = []
    private(set) var chosen: [String] = []
    var refuses = false
    var offline = false
    var lacks: Set<String> = []
    var making: LookMaking?
    var drawingFails: DeviceAPIError?
    var drawingTakes = Duration.zero
    let drawing = AsyncStream.makeStream(of: Void.self)
    private(set) var sent: [Data] = []
    private(set) var deleted: [String] = []
    private var made: [HimawariLook] = []

    static func picture(_ look: String, _ picture: LookPicture) -> Data { Data("\(look) \(picture.rawValue)".utf8) }
    static func digest(_ data: Data) -> String { Hashing.sha256(data).map { String(format: "%02x", $0) }.joined() }

    static func look(_ id: String) -> HimawariLook {
        let pictures = Dictionary(uniqueKeysWithValues: LookPicture.allCases.map { ($0.rawValue, digest(picture(id, $0))) })
        return HimawariLook(id: id, name: ["zh": "中\(id)", "en": id], pictures: id == "sunflower" ? nil : pictures)
    }

    static let all = ["sunflower", "cat", "robot"].map(look)

    static let mug = HimawariLook(id: "mug", name: ["en": "mug"], pictures: look("mug").pictures, madeAt: "2027-01-01T00:00:00.000Z")

    private var answer: LooksAnswer { LooksAnswer(current: current, firstMeeting: chosen.isEmpty, looks: Self.all + made, making: making) }

    func make(lookFrom thing: Data) async throws -> FreshLook {
        let (wait, fails) = lock.withLock {
            sent.append(thing)
            return (drawingTakes, drawingFails)
        }
        drawing.continuation.yield()
        try await Task.sleep(for: wait)
        if let fails { throw fails }
        return FreshLook(look: Self.mug, frame: LookFrame(left: -0.1, top: -0.2, side: 1.2))
    }

    func delete(look: String) async throws -> LooksAnswer {
        try lock.withLock {
            if offline { throw URLError(.notConnectedToInternet) }
            deleted.append(look)
            made.removeAll { $0.id == look }
            if current == look { current = "sunflower" }
            return answer
        }
    }

    func looks() async throws -> LooksAnswer {
        try lock.withLock {
            if offline { throw URLError(.notConnectedToInternet) }
            return answer
        }
    }

    func choose(look: String) async throws -> LooksAnswer {
        try await Task.sleep(for: .milliseconds(look == "cat" ? 60 : 5))
        return try lock.withLock {
            if refuses { throw URLError(.badServerResponse) }
            chosen.append(look)
            current = look
            if look == Self.mug.id, made.isEmpty { made = [Self.mug] }
            return answer
        }
    }

    func lookPicture(_ digest: String) async throws -> Data {
        try lock.withLock {
            asked.append(digest)
            for look in Self.all + [Self.mug] {
                for picture in LookPicture.allCases {
                    let data = Self.picture(look.id, picture)
                    if Self.digest(data) == digest {
                        if lacks.contains("\(look.id) \(picture.rawValue)") { return Data("broken".utf8) }
                        return data
                    }
                }
            }
            throw URLError(.fileDoesNotExist)
        }
    }

    func switchElsewhere(to look: String) { lock.withLock { current = look } }
}

@MainActor
struct LooksTests {
    private let shelf = LookShelf(directory: FileManager.default.temporaryDirectory.appendingPathComponent("looks-\(UUID().uuidString)"))
    private let server = LooksServer()

    private func connected() -> Looks {
        let looks = Looks(shelf: shelf)
        looks.connect(server)
        return looks
    }

    @Test func nothingChangesForSomeoneWhoNeverChose() async {
        let looks = connected()
        #expect(looks.shown == .sunflower)
        await looks.refresh()
        #expect(looks.shown == .sunflower && looks.current == "sunflower")
        #expect(looks.listed?.looks.map(\.id) == ["sunflower", "cat", "robot"])
        #expect(looks.picture(of: LooksServer.look("cat"))?.files.keys.sorted { $0.rawValue < $1.rawValue } == [.idle], "the row needs one picture of each look and no more")
    }

    @Test func choosingShowsItAtOnceAndKeepsItWithoutTheServer() async {
        let looks = connected()
        await looks.refresh()
        let cat = LooksServer.look("cat")
        async let done = looks.choose(cat)
        while looks.choosing == nil { await Task.yield() }
        #expect(looks.shown.id == "cat" && looks.current == "cat", "the tap waits for the server")
        #expect(await done)
        #expect(looks.shown.files.count == LookPicture.allCases.count)
        server.offline = true
        let later = Looks(shelf: shelf)
        #expect(later.shown == looks.shown)
        #expect(shelf.shown() == looks.shown, "the lock screen reads another look")
    }

    @Test func aRefusedChoiceGoesBackAndSaysSo() async {
        let looks = connected()
        await looks.refresh()
        server.refuses = true
        #expect(await looks.choose(LooksServer.look("cat")) == false)
        #expect(looks.shown == .sunflower && looks.couldNotChange && looks.current == "sunflower")
        server.refuses = false
        #expect(await looks.choose(LooksServer.look("robot")))
        #expect(looks.shown.id == "robot" && !looks.couldNotChange)
    }

    @Test func onlySomeoneNewIsAskedAndNobodyIsLockedOut() async {
        let looks = connected()
        #expect(!looks.asksForAFirst, "the question came before the server answered")
        await looks.refresh()
        #expect(looks.asksForAFirst)
        server.refuses = true
        await looks.chooseFirst(LooksServer.look("cat"))
        #expect(looks.asksForAFirst && looks.couldNotChange, "the question went away although the cat was not kept")
        await looks.chooseFirst(LooksServer.look("sunflower"))
        #expect(!looks.asksForAFirst, "keeping the sunflower needs the server")
        server.refuses = false
        let again = connected()
        await again.refresh()
        await again.chooseFirst(LooksServer.look("robot"))
        #expect(!again.asksForAFirst && again.shown.id == "robot")
        let later = connected()
        await later.refresh()
        #expect(!later.asksForAFirst, "someone who chose is asked again")
    }

    @Test func theLastTapWinsOnTheServerToo() async {
        let looks = connected()
        await looks.refresh()
        async let first = looks.choose(LooksServer.look("cat"))
        while looks.choosing != "cat" { await Task.yield() }
        async let second = looks.choose(LooksServer.look("robot"))
        _ = await (first, second)
        #expect(server.chosen == ["cat", "robot"])
        #expect(looks.shown.id == "robot" && looks.current == "robot" && looks.choosing == nil)
    }

    @Test func aChangeOnAnotherDeviceArrives() async {
        let looks = connected()
        await looks.refresh()
        server.switchElsewhere(to: "robot")
        await looks.refresh()
        #expect(looks.shown.id == "robot")
        let asked = server.asked.count
        await looks.refresh()
        #expect(server.asked.count == asked, "pictures already here are fetched again")
    }

    @Test func aPictureThatIsNotWhatTheServerPromisedIsNotKept() async {
        server.lacks = ["cat idle"]
        let looks = connected()
        server.switchElsewhere(to: "cat")
        await looks.refresh()
        #expect(looks.shown == .sunflower)
        server.lacks = ["cat think"]
        await looks.refresh()
        #expect(looks.shown.id == "cat")
        #expect(looks.shown.files[.think] == nil && looks.shown.file(.think) == looks.shown.files[.idle])
    }

    @Test func signingOutForgetsTheLook() async {
        let looks = connected()
        await looks.refresh()
        _ = await looks.choose(LooksServer.look("cat"))
        looks.forget()
        #expect(looks.shown == .sunflower && looks.listed == nil)
        #expect(shelf.shown() == .sunflower)
    }

    @Test func aLookYouMadeIsReallyDeletedAndTheSunflowerComesBack() async throws {
        server.making = LookMaking(company: "Meta")
        let looks = connected()
        await looks.refresh()
        let living = try await looks.bringToLife(Data("thing".utf8))
        #expect(await looks.choose(living.look))
        #expect(looks.shown.id == "mug" && looks.listed?.looks.last?.isMine == true)
        #expect(await looks.remove(LooksServer.look("cat")) == false, "a ready-made look can be deleted")
        server.offline = true
        #expect(await looks.remove(living.look) == false)
        #expect(looks.couldNotChange && looks.shown.id == "mug")
        server.offline = false
        #expect(await looks.remove(living.look))
        #expect(server.deleted == ["mug"] && looks.shown == .sunflower)
        #expect(looks.picture(of: living.look) == nil && shelf.shown() == .sunflower)
    }

    @Test func namesFollowTheLanguageOfTheApp() {
        let cat = LooksServer.look("cat")
        #expect(cat.name(in: "zh-Hans") == "中cat")
        #expect(cat.name(in: "fr") == "cat")
    }

    @Test func theSignalIsReadFromTheStream() {
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "look.changed", data: "{}", id: nil)) == .looksChanged)
    }
}
