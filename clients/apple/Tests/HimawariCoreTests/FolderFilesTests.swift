#if canImport(SQLite3)
import Foundation
@testable import HimawariCore
import Testing

private struct PlainReader: FileReading {
    func contents(of file: ListedFile) -> FileContents {
        switch FileSearch.type(file.address.name) {
        case "txt", "pdf": .readable
        case "pages": .hidden
        default: .wordless
        }
    }

    func words(in file: URL, isStopped: () -> Bool) throws -> FileWords {
        let text = String(decoding: try Data(contentsOf: file), as: UTF8.self)
        return text.hasPrefix("%locked") ? .unreadable : .read(text)
    }
}

private final class Desk {
    let base: URL
    let files: FolderFiles
    let folder: ChosenFolder

    init(canChange: Bool = true, limits: FolderFiles.Limits = .init(), now: @escaping @Sendable () -> Date = Date.init) throws {
        base = FileManager.default.temporaryDirectory.appendingPathComponent("desk-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: base.appendingPathComponent("store"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: base.appendingPathComponent("docs"), withIntermediateDirectories: true)
        let door = FolderDoor { bookmark in FolderDoor.Opened(root: URL(fileURLWithPath: String(decoding: bookmark, as: UTF8.self), isDirectory: true)) }
        files = FolderFiles(directory: base.appendingPathComponent("store"), door: door, reader: PlainReader(), limits: limits, now: now)
        folder = ChosenFolder(id: "docs", name: "文稿", bookmark: Data(base.appendingPathComponent("docs").path.utf8), canChange: canChange)
        try files.add(folder)
    }

    deinit { try? FileManager.default.removeItem(at: base) }

    func place(_ path: String) -> URL { base.appendingPathComponent("docs").appendingPathComponent(path) }

    func put(_ path: String, _ text: String, changed: Double = 1_767_000_000) throws {
        let place = place(path)
        try FileManager.default.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: place)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: changed)], ofItemAtPath: place.path)
    }

    func text(_ path: String) -> String? { (try? Data(contentsOf: place(path))).map { String(decoding: $0, as: UTF8.self) } }

    func find(_ args: JSONObject) throws -> JSONObject {
        try files.find(FileQuestion(DeviceActionArguments(args)), locked: false, within: 65536)
    }

    func names(_ args: JSONObject) throws -> [String] {
        try find(args)["files"]?.items.compactMap { $0["name"]?.string } ?? []
    }

    func give(_ text: String) throws -> (file: URL, sha256: String) {
        let place = base.appendingPathComponent(UUID().uuidString)
        try Data(text.utf8).write(to: place)
        return (place, try Hashing.sha256Hex(ChatFileInMemory(Data(text.utf8)), pieceBytes: 1024))
    }
}

private extension DeviceActionValue {
    var items: [JSONObject] {
        if case let .array(values) = self { return values.compactMap(\.object) }
        return []
    }
}

private func delivery(_ action: String, _ args: JSONObject, id: String = "dact_1") -> DeviceActionDelivery {
    DeviceActionDelivery(
        id: id, mode: .perform, action: action, schemaVersion: 1, arguments: args, ownerPresence: false, readBack: .readItem,
        snapshotBefore: true, reversible: true, risk: "LOW", expiresAt: DeviceActionTime.stamp(Date().addingTimeInterval(600)), detail: [:]
    )
}

private func fails(_ problem: FolderFilesProblem, _ work: () throws -> some Any) {
    #expect(throws: DeviceActionFailure(.system(problem.rawValue))) { _ = try work() }
}

@Suite("[FILES] 在你选的文件夹里当场找")
struct FolderFindTests {
    @Test("按文件里的字、名字、文件夹名都找得到，对上越多越前，带上前后文")
    func words() throws {
        let desk = try Desk()
        try desk.put("租房/合同.txt", "第一条 押金\n第八条 解约须提前\n六十天通知\n第九条 其他")
        try desk.put("解约说明.txt", "没有别的", changed: 1_768_000_000)
        try desk.put("菜谱.txt", "番茄炒蛋", changed: 1_769_000_000)
        let answer = try desk.find(["words": .strings(["提前六十天", "解约"])])
        let files = answer["files"]?.items ?? []
        #expect(files.compactMap { $0["name"]?.string } == ["合同.txt", "解约说明.txt"])
        #expect(files[0]["matchedWords"]?.strings == ["提前六十天", "解约"])
        #expect(files[0]["excerpt"]?.string?.contains("解约须提前 六十天通知") == true)
        #expect(files[0]["fileId"]?.string == "docs:租房/合同.txt" && files[0]["path"]?.string == "租房" && files[0]["folder"]?.string == "文稿")
        #expect(answer["found"] == .number(2) && answer["unread"] == .number(0) && answer["noText"] == .number(0))
        #expect(answer["folders"]?.items.first?["canChange"] == .bool(true))
        #expect(try desk.names(["words": .strings(["租房"])]) == ["合同.txt"])
    }

    @Test("[reverse] 没有的就说没有；隐藏文件和指向文件夹外面的链接看不见")
    func nothing() throws {
        let desk = try Desk()
        try desk.put("a.txt", "字")
        try desk.put(".secret.txt", "密")
        try Data("外".utf8).write(to: desk.base.appendingPathComponent("outside.txt"))
        try FileManager.default.createSymbolicLink(at: desk.place("link.txt"), withDestinationURL: desk.base.appendingPathComponent("outside.txt"))
        #expect(try desk.find(["words": .strings(["不存在"])])["found"] == .number(0))
        #expect(try desk.names([:]) == ["a.txt"])
        for id in ["docs:../outside.txt", "docs:link.txt", "docs:.secret.txt", "docs:", "nowhere"] {
            #expect(throws: DeviceActionFailure.self) { try desk.files.open(id, locked: false) }
        }
    }

    @Test("类型和时间收窄；什么都不填给最近改过的；接着看后面的")
    func narrowing() throws {
        var limits = FolderFiles.Limits()
        limits.shownAtOnce = 2
        let desk = try Desk(limits: limits)
        try desk.put("old.pdf", "x", changed: 1_700_000_000)
        try desk.put("new.pdf", "x", changed: 1_769_000_000)
        try desk.put("mid.txt", "x", changed: 1_768_000_000)
        #expect(try desk.names([:]) == ["new.pdf", "mid.txt"])
        #expect(try desk.names(["skip": .number(2)]) == ["old.pdf"])
        #expect(try desk.names(["types": .strings([".PDF"])]) == ["new.pdf", "old.pdf"])
        #expect(try desk.names(["types": .strings(["pdf"]), "to": .string("2024-01-01T00:00")]) == ["old.pdf"])
        #expect(throws: DeviceActionFailure(.targetMissing)) { try desk.find(["folderId": .string("other")]) }
    }

    @Test("没读完的、读不出字的照实报数；视频这类本来没字的不算；改过的重新读")
    func gaps() throws {
        var limits = FolderFiles.Limits()
        limits.reading = .zero
        let slow = try Desk(limits: limits)
        try slow.put("a.txt", "合同")
        #expect(try slow.find(["words": .strings(["合同"])])["unread"] == .number(1))
        let finished = slow.files.readAhead { false }
        #expect(finished)
        #expect(try slow.find(["words": .strings(["合同"])])["unread"] == .number(0))
        #expect(try slow.names(["words": .strings(["合同"])]) == ["a.txt"])
        let desk = try Desk()
        try desk.put("b.txt", "%locked")
        try desk.put("c.pages", "x")
        try desk.put("d.mp4", "x")
        #expect(try desk.find(["words": .strings(["字"])])["noText"] == .number(2))
        try desk.put("b.txt", "有字了", changed: 1_769_000_000)
        #expect(try desk.names(["words": .strings(["字"])]) == ["b.txt"])
    }

    @Test("关着、没选过文件夹、文件夹打不开，三种分开说；锁着打不开说锁着")
    func refusals() throws {
        let desk = try Desk()
        try desk.files.setOn(false)
        fails(.switchedOff) { try desk.find([:]) }
        try desk.files.setOn(true)
        try FileManager.default.removeItem(at: desk.base.appendingPathComponent("docs"))
        fails(.unreachable) { try desk.find([:]) }
        fails(.locked) { try desk.files.find(FileQuestion(DeviceActionArguments([:])), locked: true, within: nil) }
        try desk.files.remove("docs")
        fails(.noFolder) { try desk.find([:]) }
    }

    @Test("一个文件夹打不开，另一个照找，并指出哪个打不开")
    func partlyReachable() throws {
        let desk = try Desk()
        try desk.put("a.txt", "字")
        try desk.files.add(ChosenFolder(id: "gone", name: "网盘", bookmark: Data("/nowhere".utf8)))
        let answer = try desk.find([:])
        #expect(answer["found"] == .number(1))
        #expect(answer["folders"]?.items.map { $0["unreachable"]?.bool } == [nil, true])
    }

    @Test("同一个文件夹选两次只留一个；选了里面的又选外面的，一份文件只出现一次，按里面那个的")
    func overlapping() throws {
        let desk = try Desk()
        try desk.put("租房/合同.txt", "字")
        try desk.files.add(ChosenFolder(id: "again", name: "文稿", bookmark: desk.folder.bookmark))
        try desk.files.add(ChosenFolder(id: "inner", name: "租房", bookmark: Data(desk.place("租房").path.utf8)))
        #expect(try desk.files.book.read().folders.map(\.id) == ["docs", "inner"])
        #expect(try desk.find([:])["files"]?.items.map { $0["fileId"]?.string } == ["inner:合同.txt"])
    }

    @Test("选了整个 iCloud 云盘或整台手机时，不拿系统内部的名字当名字")
    func placeNames() {
        #expect(ChosenFolder.Place(folder: "com~apple~CloudDocs", shownAs: "com~apple~CloudDocs") == .wholeCloudDrive)
        #expect(ChosenFolder.Place(folder: "File Provider Storage", shownAs: nil) == .wholeDevice)
        #expect(ChosenFolder.Place(folder: "Downloads", shownAs: "下载") == .named("下载"))
        #expect(ChosenFolder.Place(folder: "租房", shownAs: "") == .named("租房"))
    }

    @Test("拿掉一个文件夹，读过的字一起删")
    func removed() throws {
        let desk = try Desk()
        try desk.put("a.txt", "字")
        _ = try desk.find(["words": .strings(["字"])])
        let catalog = FileCatalog.location(under: desk.base.appendingPathComponent("store"))
        #expect(try FileCatalog.existing(at: catalog)?.versions(in: "docs").count == 1)
        try desk.files.remove("docs")
        #expect(try FileCatalog.existing(at: catalog)?.versions(in: "docs").isEmpty == true)
    }
}

@Suite("[FILES] 步骤页里的找文件")
struct FileSearchStepTests {
    private func step(_ input: String, output: String? = nil, phase: ExecutionPhase = .completed) -> ProcessStep {
        ProcessStep(id: UUID().uuidString, title: "", icon: .world, phase: phase, startedAt: Date(), endedAt: Date(), input: input, tool: "device_action", output: output)
    }

    @Test("写得出在哪几个文件夹、按什么找的，找到的里哪份读了")
    func found() throws {
        let output = #"{"done":true,"evidence":{"done":{"found":2,"folders":[{"folderId":"i","name":"iCloud 云盘"},{"folderId":"d","name":"下载"}],"files":[{"fileId":"i:a.pdf","name":"a.pdf","folder":"iCloud 云盘"},{"fileId":"i:b.pdf","name":"b.pdf","folder":"iCloud 云盘"}]}}}"#
        let search = try #require(FileSearchStep(step(#"{"action":"files.find","arguments":{"words":["租"],"types":["pdf"],"from":"2026-12-01T00:00"}}"#, output: output)))
        #expect(search.words == ["租"] && search.types == ["pdf"] && search.from != nil && search.to == nil)
        #expect(search.folders == ["iCloud 云盘", "下载"] && search.files.map(\.name) == ["a.pdf", "b.pdf"])
        #expect(search.opened(by: [step(#"{"action":"files.open","arguments":{"fileId":"i:a.pdf"}}"#), step(#"{"action":"files.open","arguments":{"fileId":"i:b.pdf"}}"#, phase: .failed)]) == ["i:a.pdf"])
        #expect(FileSearchStep(step(#"{"action":"files.find","arguments":{"folderId":"d"}}"#, output: output))?.folders == ["下载"])
    }

    @Test("[reverse] 别的动作不当成找文件")
    func others() {
        #expect(FileSearchStep(step(#"{"action":"photos.find","arguments":{}}"#)) == nil)
    }
}

@Suite("[FILES] 存、改、删和撤回")
struct FolderChangeTests {
    private func run(_ desk: Desk, _ action: String, _ args: JSONObject, giving text: String? = nil, id: String = "dact_1") throws -> DeviceActionReading {
        var args = args
        let given = try text.map(desk.give)
        if let given { args["file"] = .string(given.sha256) }
        let change = delivery(action, args, id: id)
        _ = try desk.files.snapshot(change)
        _ = try desk.files.perform(change, with: given?.file)
        return try desk.files.readBack(change)
    }

    private func matched(_ reading: DeviceActionReading) -> Bool {
        if case .matches = reading { return true }
        return false
    }

    @Test("存新文件，子文件夹没有就建；撤回就拿掉；同名的不盖")
    func save() throws {
        let desk = try Desk()
        #expect(matched(try run(desk, "files.save", ["folderId": .string("docs"), "path": .string("旅行/京都"), "name": .string("行程.txt")], giving: "第一天")))
        #expect(desk.text("旅行/京都/行程.txt") == "第一天")
        fails(.nameTaken) { try run(desk, "files.save", ["folderId": .string("docs"), "path": .string("旅行/京都"), "name": .string("行程.txt")], giving: "第二版", id: "dact_2") }
        #expect(desk.text("旅行/京都/行程.txt") == "第一天")
        _ = try desk.files.undo("dact_1")
        #expect(desk.text("旅行/京都/行程.txt") == nil)
        #expect(matched(try desk.files.readBack(delivery("files.undo", ["changeId": .string("dact_1")]))))
    }

    @Test("说了要盖才盖，撤回换回原来的")
    func replace() throws {
        let desk = try Desk()
        try desk.put("表.txt", "旧")
        #expect(matched(try run(desk, "files.save", ["folderId": .string("docs"), "name": .string("表.txt"), "replace": .bool(true)], giving: "新")))
        #expect(desk.text("表.txt") == "新")
        _ = try desk.files.undo("dact_1")
        #expect(desk.text("表.txt") == "旧")
    }

    @Test("改原来的先留底；看过之后又变了就不改；撤回前又被你改过就不动")
    func change() throws {
        let desk = try Desk()
        try desk.put("简历.txt", "一版")
        let opened = try desk.files.open("docs:简历.txt", locked: false)
        #expect(try Data(contentsOf: opened.file) == Data("一版".utf8) && opened.name == "简历.txt")
        let args: JSONObject = ["fileId": .string("docs:简历.txt"), "version": opened.answer["version"] ?? .null]
        #expect(matched(try run(desk, "files.change", args, giving: "二版")))
        #expect(desk.text("简历.txt") == "二版")
        fails(.changedSince) { try run(desk, "files.change", args, giving: "三版", id: "dact_2") }
        try desk.put("简历.txt", "你自己又改了", changed: 1_769_000_000)
        fails(.changedSince) { try desk.files.undo("dact_1") }
        #expect(desk.text("简历.txt") == "你自己又改了")
    }

    @Test("删掉能放回原处；原处又有了同名的就不盖")
    func delete() throws {
        let desk = try Desk()
        try desk.put("旧/稿.txt", "稿")
        #expect(matched(try run(desk, "files.delete", ["fileId": .string("docs:旧/稿.txt")])))
        #expect(desk.text("旧/稿.txt") == nil)
        try desk.put("旧/稿.txt", "新稿")
        fails(.nameTaken) { try desk.files.undo("dact_1") }
        try FileManager.default.removeItem(at: desk.place("旧/稿.txt"))
        _ = try desk.files.undo("dact_1")
        #expect(desk.text("旧/稿.txt") == "稿")
    }

    @Test("只能看的文件夹什么都不动；你同意改成能看能改，这次就做成，以后也能改")
    func viewOnly() throws {
        let desk = try Desk(canChange: false)
        let args: JSONObject = ["folderId": .string("docs"), "name": .string("a.txt")]
        fails(.viewOnly) { try run(desk, "files.save", args, giving: "字") }
        #expect(desk.text("a.txt") == nil)
        let agreed: JSONObject = ["folderId": .string("docs"), "name": .string("a.txt"), "allowChange": .bool(true)]
        #expect(matched(try run(desk, "files.save", agreed, giving: "字")))
        #expect(try desk.files.book.read().folders.first?.canChange == true)
    }

    @Test("在软件里打开只给能改的文件夹里真有的文件，只能看的、没有的、想跑出去的都不给")
    func placesToOpenInAnApp() throws {
        let desk = try Desk()
        try desk.put("账/家庭账本.txt", "房租")
        let place = try desk.files.changeablePlace(of: "docs:账/家庭账本.txt")
        #expect(place?.resolvingSymlinksInPath() == desk.place("账/家庭账本.txt").resolvingSymlinksInPath())
        #expect(throws: DeviceActionFailure(.targetMissing)) { try desk.files.changeablePlace(of: "docs:没有.txt") }
        #expect(throws: DeviceActionFailure(.badArguments)) { try desk.files.changeablePlace(of: "docs:../store") }
        fails(.unreachable) { try desk.files.changeablePlace(of: "other:a.txt") }
        let onlyReads = try Desk(canChange: false)
        try onlyReads.put("a.txt", "字")
        #expect(try onlyReads.files.changeablePlace(of: "docs:a.txt") == nil)
    }

    @Test("[reverse] 名字和路径想跑出文件夹就不做")
    func escaping() throws {
        let desk = try Desk()
        for args in [["name": "../a.txt"], ["name": "a.txt", "path": "../b"], ["name": ".hidden"], ["name": "a.txt", "path": "b//c"]] {
            var wanted: JSONObject = ["folderId": .string("docs")]
            for (key, value) in args { wanted[key] = .string(value) }
            #expect(throws: DeviceActionFailure(.badArguments)) { try run(desk, "files.save", wanted, giving: "字") }
        }
        try FileManager.default.createSymbolicLink(at: desk.place("out"), withDestinationURL: desk.base)
        #expect(throws: (any Error).self) { try run(desk, "files.save", ["folderId": .string("docs"), "path": .string("out"), "name": .string("a.txt")], giving: "字") }
        #expect(!FileManager.default.fileExists(atPath: desk.base.appendingPathComponent("a.txt").path))
    }

    @Test("账号删掉以后，选过的文件夹、读过的字、留底都清掉，你自己的文件不动；没用过也能清")
    func accountErased() throws {
        let desk = try Desk()
        try desk.put("表.txt", "旧")
        _ = try desk.find(["words": .strings(["旧"])])
        #expect(matched(try run(desk, "files.save", ["folderId": .string("docs"), "name": .string("表.txt"), "replace": .bool(true)], giving: "新")))
        let store = desk.base.appendingPathComponent("store")
        #expect(FileManager.default.fileExists(atPath: FileChangeBook.location(under: store).path))
        #expect(KeptOnDevice.empty([desk.base.appendingPathComponent("store")]))
        #expect(try desk.files.book.read() == ChosenFolders())
        #expect(!FileCatalog.exists(at: FileCatalog.location(under: store)))
        #expect(try FileManager.default.contentsOfDirectory(atPath: FileChangeBook.location(under: store).path).isEmpty)
        #expect(desk.text("表.txt") == "新")
        #expect(KeptOnDevice.empty([desk.base.appendingPathComponent("store")]))
    }

    @Test("留底过了三十天就清掉，撤不回时说找不到")
    func expiry() throws {
        let clock = Clock()
        let desk = try Desk(now: { clock.now })
        try desk.put("a.txt", "旧")
        _ = try run(desk, "files.delete", ["fileId": .string("docs:a.txt")])
        clock.now += 31 * 86400
        _ = try run(desk, "files.save", ["folderId": .string("docs"), "name": .string("b.txt")], giving: "新", id: "dact_2")
        #expect(throws: DeviceActionFailure(.targetMissing)) { try desk.files.undo("dact_1") }
        let kept = try FileManager.default.contentsOfDirectory(atPath: desk.base.appendingPathComponent("store/file-changes").path)
        #expect(kept == ["changes.json"])
    }

    private final class Clock: @unchecked Sendable {
        var now = Date(timeIntervalSince1970: 1_769_000_000)
    }
}
#endif
