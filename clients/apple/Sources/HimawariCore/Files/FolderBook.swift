import Foundation

public struct ChosenFolder: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public var name: String
    public var bookmark: Data
    public var canChange: Bool
    public let isCloudDrive: Bool

    public init(id: String = UUID().uuidString.lowercased(), name: String, bookmark: Data, canChange: Bool = false, isCloudDrive: Bool = false) {
        self.id = id
        self.name = name
        self.bookmark = bookmark
        self.canChange = canChange
        self.isCloudDrive = isCloudDrive
    }
}

public extension ChosenFolder {
    enum Place: Sendable, Equatable {
        case wholeCloudDrive
        case wholeDevice
        case named(String)

        public init(folder: String, shownAs name: String?) {
            self = switch folder {
            case "com~apple~CloudDocs": .wholeCloudDrive
            case "File Provider Storage": .wholeDevice
            default: .named(name.flatMap { $0.isEmpty ? nil : $0 } ?? folder)
            }
        }
    }
}

public struct ChosenFolders: Codable, Sendable, Equatable {
    public var on: Bool
    public var folders: [ChosenFolder]

    public init(on: Bool = false, folders: [ChosenFolder] = []) {
        self.on = on
        self.folders = folders
    }
}

public enum FolderBookError: Error, Equatable {
    case unreadable
}

public final class FolderBook: @unchecked Sendable {
    private let file: URL
    private let lock = NSLock()

    public init(file: URL) {
        self.file = file
    }

    public static func location(under directory: URL) -> URL {
        directory.appendingPathComponent("chosen-folders.json")
    }

    public func read() throws -> ChosenFolders {
        try lock.withLock { try load() }
    }

    @discardableResult
    public func update(_ change: (inout ChosenFolders) -> Void) throws -> ChosenFolders {
        try lock.withLock {
            var book = try load()
            change(&book)
            let data = try JSONEncoder().encode(book)
            #if os(iOS)
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try data.write(to: file, options: [.atomic])
            #endif
            return book
        }
    }

    private func load() throws -> ChosenFolders {
        guard FileManager.default.fileExists(atPath: file.path) else { return ChosenFolders() }
        guard let data = try? Data(contentsOf: file), let book = try? JSONDecoder().decode(ChosenFolders.self, from: data) else {
            throw FolderBookError.unreadable
        }
        return book
    }
}

public struct FolderDoor: Sendable {
    public struct Opened: Sendable {
        public let root: URL
        public let renewed: Data?
        public let close: @Sendable () -> Void

        public init(root: URL, renewed: Data? = nil, close: @escaping @Sendable () -> Void = {}) {
            self.root = root
            self.renewed = renewed
            self.close = close
        }
    }

    public let open: @Sendable (Data) throws -> Opened

    public init(open: @escaping @Sendable (Data) throws -> Opened) {
        self.open = open
    }
}
