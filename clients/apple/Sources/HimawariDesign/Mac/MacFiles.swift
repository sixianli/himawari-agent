#if os(macOS)
import AppKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

@MainActor
public enum MacFiles {
    public static func open(_ url: URL) {
        NSWorkspace.shared.open(url)
    }

    public static func open(_ data: Data, named name: String) throws {
        let type = CGImageSourceCreateWithData(data as CFData, nil).flatMap(CGImageSourceGetType).flatMap { UTType($0 as String) } ?? .png
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let picture = folder.appendingPathComponent(name.replacingOccurrences(of: "/", with: "-")).appendingPathExtension(for: type)
        try data.write(to: picture)
        open(picture)
    }

    @discardableResult
    public static func save(_ url: URL, named name: String) throws -> Bool {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let place = panel.url else { return false }
        if FileManager.default.fileExists(atPath: place.path) {
            _ = try FileManager.default.replaceItemAt(place, withItemAt: copy(of: url))
        } else {
            try FileManager.default.copyItem(at: url, to: place)
        }
        return true
    }

    private static func copy(of url: URL) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let copied = folder.appendingPathComponent(url.lastPathComponent)
        try FileManager.default.copyItem(at: url, to: copied)
        return copied
    }

    public static func dragged(named name: String, load: @escaping @MainActor @Sendable () async throws -> URL) -> NSItemProvider {
        let provider = NSItemProvider()
        provider.suggestedName = (name as NSString).deletingPathExtension
        let type = UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
        provider.registerFileRepresentation(for: type, visibility: .all) { done in
            let finish = SendableCompletion(done)
            Task { @MainActor in
                do {
                    finish(try await load(), nil)
                } catch {
                    finish(nil, error)
                }
            }
            return nil
        }
        return provider
    }
}

private struct SendableCompletion: @unchecked Sendable {
    private let done: (URL?, Bool, (any Error)?) -> Void

    init(_ done: @escaping (URL?, Bool, (any Error)?) -> Void) {
        self.done = done
    }

    func callAsFunction(_ url: URL?, _ error: (any Error)?) {
        done(url, false, error)
    }
}
#endif
