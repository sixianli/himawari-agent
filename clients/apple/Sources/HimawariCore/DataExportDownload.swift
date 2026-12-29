import Foundation

public struct DataExportArchive: Equatable, Sendable {
    public let exportId: String
    public let fileName: String
    public let sizeBytes: Int
    public let sha256: String

    public init(exportId: String, fileName: String, sizeBytes: Int, sha256: String) {
        self.exportId = exportId
        self.fileName = fileName
        self.sizeBytes = sizeBytes
        self.sha256 = sha256
    }
}

public enum DataExportDownloadError: Error, Equatable, Sendable {
    case damaged
}

extension DeviceAPI {
    public func dataExportPart(exportId: String, offset: Int, length: Int) async throws -> Data {
        try await http.send(
            DeviceRequest(method: "GET", path: "data-export/archive", query: [
                URLQueryItem(name: "exportId", value: exportId),
                URLQueryItem(name: "offset", value: String(offset)),
                URLQueryItem(name: "length", value: String(length)),
            ])
        )
    }
}

public struct DataExportDownloader: Sendable {
    public typealias ReadPart = @Sendable (_ exportId: String, _ offset: Int, _ length: Int) async throws -> Data

    public static let partBytes = 4 * 1024 * 1024
    public static var defaultDirectory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("himawari-export", isDirectory: true)
    }

    private let directory: URL
    private let partBytes: Int
    private let readPart: ReadPart

    public init(directory: URL = Self.defaultDirectory, partBytes: Int = Self.partBytes, readPart: @escaping ReadPart) {
        self.directory = directory
        self.partBytes = partBytes
        self.readPart = readPart
    }

    public func download(_ archive: DataExportArchive, received: @Sendable (Int) async -> Void) async throws -> URL {
        let files = FileManager.default
        let folder = directory.appendingPathComponent(archive.exportId.replacingOccurrences(of: ":", with: "_"), isDirectory: true)
        let finished = folder.appendingPathComponent(LocalFileName.make(archive.fileName, mediaType: "application/zip"))
        if files.fileExists(atPath: finished.path) { return finished }
        try keepOnly(folder)
        let part = folder.appendingPathComponent("part")
        if !files.fileExists(atPath: part.path) {
            guard files.createFile(atPath: part.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
        }
        try await fill(part, with: archive, received: received)
        let digest = try Hashing.sha256Hex(ChatFileOnDisk(path: part.path, count: archive.sizeBytes), pieceBytes: partBytes)
        guard digest == archive.sha256 else {
            try? files.removeItem(at: part)
            throw DataExportDownloadError.damaged
        }
        try files.moveItem(at: part, to: finished)
        return finished
    }

    public func clear() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func fill(_ part: URL, with archive: DataExportArchive, received: @Sendable (Int) async -> Void) async throws {
        let handle = try FileHandle(forUpdating: part)
        defer { try? handle.close() }
        var offset = Int(try handle.seekToEnd())
        if offset > archive.sizeBytes {
            try handle.truncate(atOffset: 0)
            offset = 0
        }
        await received(offset)
        while offset < archive.sizeBytes {
            try Task.checkCancellation()
            let wanted = min(partBytes, archive.sizeBytes - offset)
            let piece = try await readPart(archive.exportId, offset, wanted)
            guard piece.count == wanted else { throw DataExportDownloadError.damaged }
            try handle.write(contentsOf: piece)
            offset += wanted
            await received(offset)
        }
    }

    private func keepOnly(_ folder: URL) throws {
        let files = FileManager.default
        for other in (try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        where other.lastPathComponent != folder.lastPathComponent {
            try? files.removeItem(at: other)
        }
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
    }
}
