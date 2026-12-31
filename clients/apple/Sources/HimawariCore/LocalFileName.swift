import Foundation
#if canImport(UniformTypeIdentifiers)
import UniformTypeIdentifiers
#endif

public enum LocalFileName {
    public static func make(_ name: String, mediaType: String) -> String {
        let safe = name.replacingOccurrences(of: "/", with: "_")
        guard (safe as NSString).pathExtension.isEmpty else { return safe }
        #if canImport(UniformTypeIdentifiers)
        let type = mediaType.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? mediaType
        if let ext = UTType(mimeType: type)?.preferredFilenameExtension {
            return "\(safe).\(ext)"
        }
        #endif
        return safe
    }

    public static func location(fileId: String, name: String, mediaType: String) -> URL {
        folder(fileId: fileId).appendingPathComponent(make(name, mediaType: mediaType))
    }

    public static func remove(fileId: String) {
        try? FileManager.default.removeItem(at: folder(fileId: fileId))
    }

    private static func folder(fileId: String) -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("himawari-files", isDirectory: true)
            .appendingPathComponent(fileId.replacingOccurrences(of: "/", with: "_"), isDirectory: true)
    }

    public static func write(_ data: Data, fileId: String, name: String, mediaType: String) throws -> URL {
        let url = location(fileId: fileId, name: name, mediaType: mediaType)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        return url
    }
}
