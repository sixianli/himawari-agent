#if DEBUG
import Foundation

private struct DemoLookFile: Decodable {
    let name: [String: String]
    let place: Int
}

private enum DemoLookFiles {
    private static let repository = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    static let served = repository.appendingPathComponent("apps/agent-service/src/looks", isDirectory: true)

    static func staged(_ name: String) -> Data? {
        try? Data(contentsOf: repository.appendingPathComponent("clients/apple/Tests/HimawariCoreTests/Fixtures/looks/\(name)"))
    }
}

public enum DemoDrawing: Sendable {
    case mug
    case refused
}

private actor DemoLookSource: LookSource {
    private static let drawingTime = Duration.seconds(2)
    private static let place = LookFrame(left: -0.118, top: -0.172, side: 1.149)

    private var answer: LooksAnswer
    private var pictures: [String: Data]
    private let drawing: DemoDrawing?
    private var made: HimawariLook?

    init(answer: LooksAnswer, pictures: [String: Data], drawing: DemoDrawing?) {
        self.answer = answer
        self.pictures = pictures
        self.drawing = drawing
    }

    func make(lookFrom thing: Data) async throws -> FreshLook {
        try await Task.sleep(for: Self.drawingTime)
        guard drawing == .mug, let picture = DemoLookFiles.staged("mug-alive.webp") else {
            throw DeviceAPIError.server(status: 422, code: "LOOK_NOT_ALLOWED", reason: LookRefusal.someoneElses.rawValue)
        }
        let look = HimawariLook.demoMug(picture)
        pictures[Hashing.sha256(picture).map { String(format: "%02x", $0) }.joined()] = picture
        made = look
        return FreshLook(look: look, frame: Self.place)
    }

    func delete(look: String) -> LooksAnswer {
        let left = answer.looks.filter { $0.id != look }
        answer = LooksAnswer(current: answer.current == look ? ShownLook.sunflower.id : answer.current, firstMeeting: answer.firstMeeting, looks: left, making: answer.making)
        return answer
    }

    func looks() -> LooksAnswer { answer }

    func choose(look: String) -> LooksAnswer {
        let looks = made?.id == look && !answer.looks.contains { $0.id == look } ? answer.looks + [made].compactMap { $0 } : answer.looks
        answer = LooksAnswer(current: look, firstMeeting: false, looks: looks, making: answer.making)
        return answer
    }

    func lookPicture(_ digest: String) throws -> Data {
        guard let data = pictures[digest] else { throw CocoaError(.fileNoSuchFile) }
        return data
    }
}

private extension HimawariLook {
    static func demoMug(_ picture: Data) -> HimawariLook {
        let digest = Hashing.sha256(picture).map { String(format: "%02x", $0) }.joined()
        let pictures = Dictionary(uniqueKeysWithValues: LookPicture.allCases.map { ($0.rawValue, digest) })
        return HimawariLook(id: "mug", name: ["zh": "我做的", "ja": "自分で作ったもの", "en": "My own"], pictures: pictures, madeAt: "2027-01-01T00:00:00.000Z")
    }
}

public struct StagedLookFinder: LookFinding {
    private static let mug = LookThing(id: 1, left: 0.344, top: 0.38, width: 0.456, height: 0.413)
    private static let notes = LookThing(id: 2, left: 0.72, top: 0.61, width: 0.28, height: 0.28)

    private let problem: LookProblem?

    public init(problem: LookProblem? = nil) {
        self.problem = problem
    }

    public static var photo: Data? { DemoLookFiles.staged("mug.jpg") }

    public func photo(_ data: Data, asSeen: Bool) -> LookPhoto { LookPhoto(data: data, width: 820, height: 820) }

    public func things(in photo: LookPhoto) throws -> [LookThing] {
        if let problem { throw problem }
        return [Self.mug, Self.notes]
    }

    public func cut(_ thing: LookThing, from photo: LookPhoto) -> LookCutOut {
        LookCutOut(png: photo.data, square: LookFrame(left: 0.33, top: 0.345, side: 0.483))
    }
}

public extension Looks {
    static func demo(wearing current: String, firstMeeting: Bool = false, drawing: DemoDrawing? = nil) -> Looks {
        let folder = DemoLookFiles.served
        let shelf = LookShelf(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true))
        var kept: [String: Data] = [:]
        var found: [(place: Int, look: HimawariLook)] = []
        for id in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] {
            let home = folder.appendingPathComponent(id, isDirectory: true)
            guard let words = try? Data(contentsOf: home.appendingPathComponent("look.json")),
                  let look = try? JSONDecoder().decode(DemoLookFile.self, from: words) else { continue }
            var pictures: [String: String] = [:]
            for picture in LookPicture.allCases {
                guard let data = try? Data(contentsOf: home.appendingPathComponent("\(picture.rawValue).webp")) else { continue }
                let digest = Hashing.sha256(data).map { String(format: "%02x", $0) }.joined()
                pictures[picture.rawValue] = digest
                kept[digest] = data
                _ = shelf.put(data, digest: digest)
            }
            found.append((look.place, HimawariLook(id: id, name: look.name, pictures: pictures.isEmpty ? nil : pictures)))
        }
        var listed = found.sorted { $0.place < $1.place }.map(\.look)
        if current == "mug", let picture = DemoLookFiles.staged("mug-alive.webp") {
            let mug = HimawariLook.demoMug(picture)
            for digest in Set((mug.pictures ?? [:]).values) {
                kept[digest] = picture
                _ = shelf.put(picture, digest: digest)
            }
            listed.append(mug)
        }
        let answer = LooksAnswer(current: current, firstMeeting: firstMeeting, looks: listed, making: drawing == nil ? nil : LookMaking(company: "Meta"))
        shelf.keep(answer)
        let looks = Looks(shelf: shelf)
        looks.connect(DemoLookSource(answer: answer, pictures: kept, drawing: drawing))
        if firstMeeting { Task { await looks.refresh() } }
        return looks
    }
}
#endif
