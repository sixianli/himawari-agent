#if canImport(PDFKit) && canImport(Vision)
import Foundation
import HimawariCore
import HimawariFiles
#if canImport(UIKit)
import UIKit
#endif

public struct FilePermission: DevicePermission {
    let files: FolderFiles

    public var id: String { "files" }
    public var name: LocalizedLine { line("文件", "Files", "ファイル") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var shownToOwner: Bool { false }
    public var ask: LocalizedLine { line("想看一下你的文件夹", "Wants to look in a folder of yours", "フォルダを見せてください") }
    public var canGiveMore: Bool { true }

    public func step(from status: DevicePermissionStatus) -> DeviceAccessStep? {
        switch status {
        case .authorized, .notDetermined: .chooseFolder
        default: .usual(from: status)
        }
    }

    public var purpose: LocalizedLine {
        line("你问到文件时，Himawari 当场在你选过的文件夹里找，只取回挑中的。",
             "When you ask about a file, Himawari looks in the folders you chose right then and brings back only what it picks.",
             "ファイルについて聞くと、選んだフォルダの中をその場で探し、選んだものだけを取り出します。")
    }

    public func status() async -> DevicePermissionStatus {
        let files = files
        guard let chosen = try? await DeviceFiles.aside({ try files.book.read() }) else { return .authorized }
        if chosen.folders.isEmpty { return .notDetermined }
        return chosen.on ? .authorized : .switchedOff
    }

    public func request() async -> DevicePermissionStatus {
        let now = await status()
        guard now == .switchedOff else { return now }
        try? await FolderKeeper(files: files).turn(on: true)
        return await status()
    }
}

public final class FileActions: DeviceActionHandler, @unchecked Sendable {
    static let unreadable = "FILES_UNREACHABLE"
    static let notFetched = "FILES_NOT_FETCHED"

    public let names = ["files.find", "files.open", "files.save", "files.change", "files.delete", "files.undo"]
    public let readOnly: Set<String> = ["files.find", "files.open"]
    public let permission: DevicePermission
    private let files: FolderFiles
    private let server: any DeviceActionFileSending & DeviceActionFileFetching

    public init(files: FolderFiles, server: any DeviceActionFileSending & DeviceActionFileFetching) {
        self.files = files
        self.server = server
        permission = FilePermission(files: files)
    }

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? {
        try await said { try self.files.snapshot(delivery) }
    }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        let files = files
        switch delivery.action {
        case "files.find":
            let question = try FileQuestion(delivery.args)
            let locked = await Self.isLocked()
            return try await said { try files.find(question, locked: locked, within: delivery.resultMaximumBytes) }
        case "files.open":
            return try await open(try delivery.args.string("fileId"), for: delivery.id)
        case "files.undo":
            let changeId = try delivery.args.string("changeId")
            return try await said { try files.undo(changeId) }
        case "files.delete":
            return try await said { try files.perform(delivery, with: nil) }
        default:
            let given = try await handedOver(delivery)
            defer { try? FileManager.default.removeItem(at: given) }
            return try await said { try files.perform(delivery, with: given) }
        }
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        try await said { try self.files.readBack(delivery) }
    }

    private func open(_ fileId: String, for actionId: String) async throws -> JSONObject {
        let locked = await Self.isLocked()
        let files = files
        let original = try await said { try files.open(fileId, locked: locked) }
        defer { try? FileManager.default.removeItem(at: original.file.deletingLastPathComponent()) }
        guard let bytes = try? original.file.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw DeviceActionFailure(.system(Self.notFetched)) }
        do {
            try await server.send(ChatFileOnDisk(path: original.file.path, count: bytes), as: .original, named: original.name, for: actionId)
        } catch {
            throw DeviceActionFailure(.system(Self.notFetched))
        }
        return original.answer
    }

    private func handedOver(_ delivery: DeviceActionDelivery) async throws -> URL {
        do {
            let data = try await server.handedOver(for: delivery.id, sha256: try delivery.args.string("file"))
            let place = FileManager.default.temporaryDirectory.appendingPathComponent("given-\(UUID().uuidString)")
            try data.write(to: place, options: .completeFileProtection)
            return place
        } catch {
            throw DeviceActionFailure(.system(Self.notFetched))
        }
    }

    private func said<Value: Sendable>(_ work: @escaping @Sendable () throws -> Value) async throws -> Value {
        do {
            return try await DeviceFiles.aside(work)
        } catch let failure as DeviceActionFailure {
            throw failure
        } catch {
            throw DeviceActionFailure(.system(Self.unreadable))
        }
    }

    @MainActor
    private static func isLocked() -> Bool {
        #if os(iOS)
        !UIApplication.shared.isProtectedDataAvailable
        #else
        false
        #endif
    }
}
#endif
