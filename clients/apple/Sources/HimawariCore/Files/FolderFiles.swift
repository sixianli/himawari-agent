#if canImport(SQLite3)
import Foundation

public enum FileContents: Sendable {
    case readable
    case hidden
    case wordless
}

public protocol FileReading: Sendable {
    func contents(of file: ListedFile) -> FileContents
    func words(in file: URL, isStopped: () -> Bool) throws -> FileWords
}

public enum FolderFilesProblem: String, Sendable {
    case locked = "FILES_LOCKED"
    case switchedOff = "FILES_SWITCHED_OFF"
    case noFolder = "FILES_NO_FOLDER"
    case unreachable = "FILES_UNREACHABLE"
    case viewOnly = "FILES_VIEW_ONLY"
    case nameTaken = "FILES_NAME_TAKEN"
    case changedSince = "FILES_CHANGED_SINCE"
    case notFetched = "FILES_NOT_FETCHED"

    var failure: DeviceActionFailure { DeviceActionFailure(.system(rawValue)) }
}

public struct FolderFiles: Sendable {
    public struct Limits: Sendable {
        public var listing: Duration = .seconds(8)
        public var reading: Duration = .seconds(7)
        public var download: TimeInterval = 60
        public var shownAtOnce = 20

        public init() {}
    }

    public struct Original: Sendable {
        public let answer: JSONObject
        public let file: URL
        public let name: String
    }

    public let book: FolderBook
    private let changes: FileChangeBook
    private let catalog: URL
    private let door: FolderDoor
    private let reader: FileReading
    private let limits: Limits
    private let now: @Sendable () -> Date

    public init(directory: URL, door: FolderDoor, reader: FileReading, limits: Limits = Limits(), now: @escaping @Sendable () -> Date = Date.init) {
        book = FolderBook(file: FolderBook.location(under: directory))
        changes = FileChangeBook(directory: FileChangeBook.location(under: directory), now: now)
        catalog = FileCatalog.location(under: directory)
        self.door = door
        self.reader = reader
        self.limits = limits
        self.now = now
    }

    public func find(_ question: FileQuestion, locked: Bool, within maximum: Int?) throws -> JSONObject {
        let chosen = try folders()
        let sought = question.folderId.map { wish in chosen.filter { $0.id == wish } } ?? chosen
        guard !sought.isEmpty else { throw DeviceActionFailure(.targetMissing) }
        let database = try FileCatalog(creatingAt: catalog)
        let deadline = ContinuousClock.now + limits.listing
        var opened: [(folder: ChosenFolder, door: FolderDoor.Opened)] = []
        defer { for entry in opened { entry.door.close() } }
        var files: [ListedFile] = []
        var unfinished = Set<String>()
        var unreachable = Set<String>()
        for folder in sought {
            guard let entered = try? enter(folder) else {
                unreachable.insert(folder.id)
                continue
            }
            opened.append((folder, entered))
        }
        var seen = Set<String>()
        for (folder, entered) in opened.sorted(by: { $0.door.root.pathComponents.count > $1.door.root.pathComponents.count }) {
            guard let listing = try? FolderListing.read(folder.id, root: entered.root, until: deadline) else {
                unreachable.insert(folder.id)
                continue
            }
            if !listing.isComplete { unfinished.insert(folder.id) }
            files += listing.files.filter { seen.insert($0.url.path).inserted }
        }
        if unreachable.count == sought.count { throw (locked ? FolderFilesProblem.locked : .unreachable).failure }
        var found = files.filter(question.covers).sorted(by: FileSearch.newer)
        var answer: JSONObject = [:]
        var matches: [String: FileMatch] = [:]
        if !question.words.isEmpty {
            let known = try readNow(found, into: database)
            for folder in sought {
                for (id, words) in try database.matches(question.words, in: folder.id) { matches[id] = FileMatch(words: words) }
            }
            for file in found {
                let named = FileSearch.named(question.words, file)
                guard !named.isEmpty else { continue }
                let inside = Set(matches[file.address.id]?.words ?? [])
                matches[file.address.id] = FileMatch(words: question.words.filter { named.contains($0) || inside.contains($0) }, inName: named.count)
            }
            for (key, count) in gaps(found.filter { matches[$0.address.id] == nil }, known) { answer[key] = .number(Double(count)) }
            found = FileSearch.order(found, matches: matches)
        }
        answer["found"] = .number(Double(found.count))
        answer["folders"] = .array(chosen.map { folder in
            var item: JSONObject = ["folderId": .string(folder.id), "name": .string(folder.name), "canChange": .bool(folder.canChange)]
            if unreachable.contains(folder.id) { item["unreachable"] = .bool(true) }
            if unfinished.contains(folder.id) { item["unfinished"] = .bool(true) }
            return .object(item)
        })
        let names = Dictionary(chosen.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let shown = try found.dropFirst(question.skip).prefix(limits.shownAtOnce).map { file in
            try described(file, folder: names[file.address.folderId] ?? "", match: matches[file.address.id], database)
        }
        let room = maximum.map { $0 - (DeviceActionListing.size(of: answer) ?? 0) }
        return DeviceActionListing.fit(shown, as: "files", within: room).merging(answer) { own, _ in own }
    }

    public func open(_ fileId: String, locked: Bool) throws -> Original {
        let (address, folder) = try target(fileId)
        return try inside(folder, locked: locked) { root in
            guard let place = FilePath.find(FilePath.parts(address.path) ?? [], in: root) else { throw DeviceActionFailure(.targetMissing) }
            let isPackage = (try? place.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            let temporary = try workspace().appendingPathComponent("original")
            try fetch(place, to: temporary, asPackage: isPackage, locked: locked)
            guard let version = FileVersion.of(place) else { throw FolderFilesProblem.notFetched.failure }
            let file: JSONObject = [
                "fileId": .string(address.id), "name": .string(address.name), "folder": .string(folder.name),
                "folderId": .string(folder.id), "path": .string(address.place), "canChange": .bool(folder.canChange),
            ]
            return Original(answer: ["file": .object(file), "version": .string(version)], file: temporary, name: isPackage ? address.name + ".zip" : address.name)
        }
    }

    public func changeablePlace(of fileId: String) throws -> URL? {
        let (address, folder) = try target(fileId)
        guard folder.canChange else { return nil }
        return try inside(folder, locked: false) { root in
            guard let place = FilePath.find(FilePath.parts(address.path) ?? [], in: root) else { throw DeviceActionFailure(.targetMissing) }
            return place
        }
    }

    public func snapshot(_ delivery: DeviceActionDelivery) throws -> JSONObject {
        let plan = try FileChangePlan(delivery)
        let folder = try folder(plan.address.folderId)
        guard folder.canChange || plan.allowsChange else { throw FolderFilesProblem.viewOnly.failure }
        return try inside(folder, locked: false) { root in
            let parts = FilePath.parts(plan.address.path) ?? []
            let present = FilePath.find(parts, in: root)
            var original: URL?
            if plan.kind == .saved {
                guard present == nil || plan.replaces else { throw FolderFilesProblem.nameTaken.failure }
            } else if present == nil {
                throw DeviceActionFailure(.targetMissing)
            }
            if let present {
                guard (try? present.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) != true else { throw DeviceActionFailure(.targetMissing) }
                let copy = try workspace().appendingPathComponent("before")
                try fetch(present, to: copy, asPackage: false, locked: false)
                if let version = plan.version, FileVersion.of(present) != version { throw FolderFilesProblem.changedSince.failure }
                original = copy
            }
            try changes.begin(
                FileChange(id: delivery.id, kind: plan.kind, folderId: folder.id, path: plan.address.path, made: plan.sha256, hasCopy: original != nil, at: now()),
                keeping: original
            )
            return ["changeId": .string(delivery.id), "name": .string(plan.address.name)]
        }
    }

    public func perform(_ delivery: DeviceActionDelivery, with file: URL?) throws -> JSONObject {
        let plan = try FileChangePlan(delivery)
        guard let change = try changes.change(delivery.id) else { throw DeviceActionFailure(.snapshotFailed) }
        let folder = try folder(plan.address.folderId)
        guard folder.canChange || plan.allowsChange else { throw FolderFilesProblem.viewOnly.failure }
        return try inside(folder, locked: false) { root in
            let parts = FilePath.parts(plan.address.path) ?? []
            if plan.kind == .deleted {
                guard let place = FilePath.find(parts, in: root) else { throw DeviceActionFailure(.targetMissing) }
                try CoordinatedFile.remove(place)
            } else {
                guard let file else { throw FolderFilesProblem.notFetched.failure }
                if let version = plan.version, FilePath.find(parts, in: root).flatMap(FileVersion.of) != version {
                    throw FolderFilesProblem.changedSince.failure
                }
                do {
                    try put(file, at: parts, in: root, replacing: change.hasCopy)
                } catch CoordinatedFileError.taken {
                    throw FolderFilesProblem.nameTaken.failure
                }
            }
            if plan.allowsChange, !folder.canChange { try setCanChange(true, folderId: folder.id) }
            var done: JSONObject = ["fileId": .string(plan.address.id), "name": .string(plan.address.name), "folder": .string(folder.name)]
            if let version = FilePath.find(parts, in: root).flatMap(FileVersion.of) { done["version"] = .string(version) }
            return done
        }
    }

    public func undo(_ changeId: String) throws -> JSONObject {
        guard let change = try changes.change(changeId) else { throw DeviceActionFailure(.targetMissing) }
        let folder = try folder(change.folderId)
        if !change.undone {
            try inside(folder, locked: false) { root in
                let parts = FilePath.parts(change.path) ?? []
                let present = FilePath.find(parts, in: root)
                if change.kind == .deleted {
                    guard present == nil else { throw FolderFilesProblem.nameTaken.failure }
                } else if let present, try sha256(of: present) != change.made {
                    throw FolderFilesProblem.changedSince.failure
                }
                if change.hasCopy {
                    try put(changes.copy(of: changeId), at: parts, in: root, replacing: present != nil)
                } else if let present {
                    try CoordinatedFile.remove(present)
                }
            }
            try changes.update(changeId) { $0.undone = true }
        }
        return ["name": .string(change.address.name), "folder": .string(folder.name)]
    }

    public func readBack(_ delivery: DeviceActionDelivery) throws -> DeviceActionReading {
        if delivery.action == FileChangePlan.undoAction {
            guard let change = try changes.change(try delivery.args.string("changeId")) else { return .unreadable }
            let state: JSONObject = ["undone": .bool(change.undone)]
            return change.undone ? .matches(state) : .differs(state)
        }
        let plan = try FileChangePlan(delivery)
        let folder = try folder(plan.address.folderId)
        return try inside(folder, locked: false) { root in
            let present = FilePath.find(FilePath.parts(plan.address.path) ?? [], in: root)
            let state: JSONObject = ["name": .string(plan.address.name), "folder": .string(folder.name), "present": .bool(present != nil)]
            if plan.kind == .deleted { return present == nil ? .matches(state) : .differs(state) }
            guard let present else { return .differs(state) }
            return try sha256(of: present) == plan.sha256 ? .matches(state) : .differs(state)
        }
    }

    public func readAhead(until isStopped: @Sendable () -> Bool) -> Bool {
        guard let chosen = try? book.read(), chosen.on, let database = try? FileCatalog.existing(at: catalog) else { return true }
        do {
            try database.forgetFolders(except: chosen.folders.map(\.id))
            for folder in chosen.folders {
                guard !isStopped() else { return false }
                guard let entered = try? enter(folder) else { continue }
                defer { entered.close() }
                guard let listing = try? FolderListing.read(folder.id, root: entered.root, until: .now + .seconds(600)) else { continue }
                let known = try database.versions(in: folder.id)
                if listing.isComplete {
                    let present = Set(listing.files.map(\.address.id))
                    try database.forget(known.keys.filter { !present.contains($0) })
                }
                for file in listing.files.sorted(by: FileSearch.newer) where isWaiting(file, known) {
                    guard !isStopped(), FileCatalog.exists(at: catalog) else { return false }
                    guard let words = try? reader.words(in: file.url, isStopped: isStopped) else { continue }
                    try database.keep(words, of: file.address, version: file.version)
                }
            }
            return true
        } catch {
            return false
        }
    }

    public func add(_ folder: ChosenFolder) throws {
        let place = (try? door.open(folder.bookmark)).map { opened in
            defer { opened.close() }
            return opened.root.standardizedFileURL.path
        }
        try book.update { chosen in
            chosen.on = true
            if let place, chosen.folders.contains(where: { self.place(of: $0) == place }) { return }
            chosen.folders.append(folder)
        }
        _ = try FileCatalog(creatingAt: catalog)
    }

    private func place(of folder: ChosenFolder) -> String? {
        guard let opened = try? door.open(folder.bookmark) else { return nil }
        defer { opened.close() }
        return opened.root.standardizedFileURL.path
    }

    public func remove(_ folderId: String) throws {
        let left = try book.update { chosen in chosen.folders.removeAll { $0.id == folderId } }
        try FileCatalog.existing(at: catalog)?.forgetFolders(except: left.folders.map(\.id))
    }

    public func setCanChange(_ canChange: Bool, folderId: String) throws {
        try book.update { chosen in
            guard let index = chosen.folders.firstIndex(where: { $0.id == folderId }) else { return }
            chosen.folders[index].canChange = canChange
        }
    }

    public func setOn(_ on: Bool) throws {
        try book.update { $0.on = on }
        if on { _ = try FileCatalog(creatingAt: catalog) } else { FileCatalog.remove(at: catalog) }
    }

    private func folders() throws -> [ChosenFolder] {
        guard let chosen = try? book.read() else { throw FolderFilesProblem.locked.failure }
        guard chosen.on else { throw FolderFilesProblem.switchedOff.failure }
        guard !chosen.folders.isEmpty else { throw FolderFilesProblem.noFolder.failure }
        return chosen.folders
    }

    private func folder(_ id: String) throws -> ChosenFolder {
        guard let folder = try folders().first(where: { $0.id == id }) else { throw FolderFilesProblem.unreachable.failure }
        return folder
    }

    private func target(_ fileId: String) throws -> (FileAddress, ChosenFolder) {
        guard let address = FileAddress(fileId) else { throw DeviceActionFailure(.badArguments) }
        return (address, try folder(address.folderId))
    }

    private func enter(_ folder: ChosenFolder) throws -> FolderDoor.Opened {
        let opened = try door.open(folder.bookmark)
        if let renewed = opened.renewed {
            try? book.update { chosen in
                guard let index = chosen.folders.firstIndex(where: { $0.id == folder.id }) else { return }
                chosen.folders[index].bookmark = renewed
            }
        }
        return opened
    }

    private func inside<Value>(_ folder: ChosenFolder, locked: Bool, _ work: (URL) throws -> Value) throws -> Value {
        guard let opened = try? enter(folder) else { throw (locked ? FolderFilesProblem.locked : .unreachable).failure }
        defer { opened.close() }
        guard (try? opened.root.checkResourceIsReachable()) == true else { throw (locked ? FolderFilesProblem.locked : .unreachable).failure }
        return try work(opened.root)
    }

    private func put(_ file: URL, at parts: [String], in root: URL, replacing: Bool) throws {
        guard let name = parts.last else { throw DeviceActionFailure(.badArguments) }
        let place = try FilePath.reach(Array(parts.dropLast()), in: root)
        try CoordinatedFile.write(file, to: FilePath.find([name], in: place) ?? place.appendingPathComponent(name), replacing: replacing)
    }

    private func fetch(_ source: URL, to destination: URL, asPackage: Bool, locked: Bool) throws {
        do {
            try CoordinatedFile.copy(source, to: destination, asPackage: asPackage, patience: limits.download)
        } catch {
            try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
            throw (locked ? FolderFilesProblem.locked : .notFetched).failure
        }
    }

    private func workspace() throws -> URL {
        let place = FileManager.default.temporaryDirectory.appendingPathComponent("file-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        return place
    }

    private func sha256(of file: URL) throws -> String {
        let bytes = (try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.intValue ?? 0
        return try Hashing.sha256Hex(ChatFileOnDisk(path: file.path, count: bytes), pieceBytes: 1 << 20)
    }

    private typealias Known = [String: (version: String, readable: Bool)]

    private func isWaiting(_ file: ListedFile, _ known: Known) -> Bool {
        file.isDownloaded && reader.contents(of: file) == .readable && known[file.address.id]?.version != file.version
    }

    private func readNow(_ files: [ListedFile], into database: FileCatalog) throws -> Known {
        var known: Known = [:]
        for folderId in Set(files.map(\.address.folderId)) { known.merge(try database.versions(in: folderId)) { _, new in new } }
        let deadline = ContinuousClock.now + limits.reading
        for file in files where isWaiting(file, known) {
            guard ContinuousClock.now < deadline, !Task.isCancelled else { break }
            guard let words = try? reader.words(in: file.url, isStopped: { ContinuousClock.now >= deadline }) else { continue }
            try database.keep(words, of: file.address, version: file.version)
            known[file.address.id] = (file.version, words != .unreadable)
        }
        return known
    }

    private func gaps(_ files: [ListedFile], _ known: Known) -> [String: Int] {
        var gaps = ["unread": 0, "notDownloaded": 0, "noText": 0]
        for file in files {
            switch reader.contents(of: file) {
            case .wordless: continue
            case .hidden: gaps["noText", default: 0] += 1
            case .readable:
                if !file.isDownloaded {
                    gaps["notDownloaded", default: 0] += 1
                } else if let read = known[file.address.id], read.version == file.version {
                    if !read.readable { gaps["noText", default: 0] += 1 }
                } else {
                    gaps["unread", default: 0] += 1
                }
            }
        }
        return gaps
    }

    private func described(_ file: ListedFile, folder: String, match: FileMatch?, _ database: FileCatalog) throws -> JSONObject {
        var item: JSONObject = [
            "fileId": .string(file.address.id), "name": .string(file.address.name), "folder": .string(folder),
            "folderId": .string(file.address.folderId), "path": .string(file.address.place),
            "bytes": .number(Double(file.bytes)), "changedAt": .string(DeviceActionTime.localText(file.changed)),
        ]
        if !file.isDownloaded { item["notDownloaded"] = .bool(true) }
        if let match {
            item["matchedWords"] = .strings(match.words)
            if let text = try database.text(of: file.address), let excerpt = FileSearch.excerpt(of: text, around: match.words) { item["excerpt"] = .string(excerpt) }
        }
        return item
    }
}

struct FileChangePlan {
    static let undoAction = "files.undo"

    let kind: FileChangeKind
    let address: FileAddress
    let allowsChange: Bool
    let replaces: Bool
    let version: String?
    let sha256: String?

    init(_ delivery: DeviceActionDelivery) throws {
        let args = delivery.args
        allowsChange = try args.optionalBool("allowChange") ?? false
        switch delivery.action {
        case "files.save":
            let name = try args.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
            let place = (try args.optionalString("path") ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
            guard FilePath.isPlain(name), let parts = FilePath.parts(place) else { throw DeviceActionFailure(.badArguments) }
            kind = .saved
            address = FileAddress(folderId: try args.string("folderId"), path: (parts + [name]).joined(separator: "/"))
            replaces = try args.optionalBool("replace") ?? false
            version = nil
            sha256 = try args.string("file")
        case "files.change", "files.delete":
            guard let target = FileAddress(try args.string("fileId")) else { throw DeviceActionFailure(.badArguments) }
            let deletes = delivery.action == "files.delete"
            kind = deletes ? .deleted : .changed
            address = target
            replaces = false
            version = deletes ? nil : try args.string("version")
            sha256 = deletes ? nil : try args.string("file")
        default:
            throw DeviceActionFailure(.notSupported)
        }
    }
}
#endif
