#if DEBUG
import Foundation

private struct DemoLookFile: Decodable {
    let name: [String: String]
    let place: Int
}

private actor DemoLookSource: LookSource {
    private var answer: LooksAnswer
    private let pictures: [String: Data]

    init(answer: LooksAnswer, pictures: [String: Data]) {
        self.answer = answer
        self.pictures = pictures
    }

    func looks() -> LooksAnswer { answer }

    func choose(look: String) -> LooksAnswer {
        answer = LooksAnswer(current: look, firstMeeting: false, looks: answer.looks)
        return answer
    }

    func lookPicture(_ digest: String) throws -> Data {
        guard let data = pictures[digest] else { throw CocoaError(.fileNoSuchFile) }
        return data
    }
}

public extension Looks {
    static func demo(wearing current: String, firstMeeting: Bool = false) -> Looks {
        let repository = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let folder = repository.appendingPathComponent("apps/agent-service/src/looks", isDirectory: true)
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
        let answer = LooksAnswer(current: current, firstMeeting: firstMeeting, looks: found.sorted { $0.place < $1.place }.map(\.look))
        shelf.keep(answer)
        let looks = Looks(shelf: shelf)
        looks.connect(DemoLookSource(answer: answer, pictures: kept))
        if firstMeeting { Task { await looks.refresh() } }
        return looks
    }
}
#endif
