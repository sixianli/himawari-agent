import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class PhoneFoldersStore {
    enum Problem: Equatable {
        case unread
        case notAdded
        case notKept
    }

    private(set) var chosen: ChosenFolders?
    private(set) var problem: Problem?
    @ObservationIgnored private let keeper: PhoneFolderKeeping

    public init(keeper: PhoneFolderKeeping) {
        self.keeper = keeper
    }

    var isOn: Bool { chosen?.on ?? false }
    var folders: [ChosenFolder] { chosen?.folders ?? [] }

    func folder(_ id: String) -> ChosenFolder? { folders.first { $0.id == id } }

    func load() async {
        do {
            chosen = try await keeper.chosen()
            problem = nil
        } catch {
            problem = .unread
        }
    }

    func add(_ folder: URL) async {
        await keep(orSay: .notAdded) { [keeper] in try await keeper.choose(folder, named: M.phoneFolderName) }
    }

    func drop(_ id: String) async {
        await keep(orSay: .notKept) { [keeper] in try await keeper.drop(id) }
    }

    func setCanChange(_ canChange: Bool, of id: String) async {
        await keep(orSay: .notKept) { [keeper] in try await keeper.setCanChange(canChange, of: id) }
    }

    func turn(on: Bool) async {
        await keep(orSay: .notKept) { [keeper] in try await keeper.turn(on: on) }
    }

    func say(_ problem: Problem) { self.problem = problem }

    private func keep(orSay failure: Problem, _ change: () async throws -> Void) async {
        do {
            try await change()
            chosen = try await keeper.chosen()
            problem = nil
        } catch {
            problem = failure
        }
    }
}

#if DEBUG
public final class DemoPhoneFolders: PhoneFolderKeeping, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: ChosenFolders

    init(_ kept: ChosenFolders) {
        self.kept = kept
    }

    @MainActor static let store = PhoneFoldersStore(keeper: DemoPhoneFolders(ChosenFolders(on: true, folders: [
        ChosenFolder(id: "demo-icloud", name: "iCloud 云盘", bookmark: Data(), isCloudDrive: true),
        ChosenFolder(id: "demo-downloads", name: "下载", bookmark: Data(), canChange: true),
    ])))

    public func chosen() async throws -> ChosenFolders { lock.withLock { kept } }

    public func choose(_ folder: URL, named: @escaping @Sendable (ChosenFolder.Place) -> String) async throws {
        lock.withLock {
            kept.on = true
            kept.folders.append(ChosenFolder(name: named(.named(folder.lastPathComponent)), bookmark: Data()))
        }
    }

    public func drop(_ folderId: String) async throws {
        lock.withLock { kept.folders.removeAll { $0.id == folderId } }
    }

    public func setCanChange(_ canChange: Bool, of folderId: String) async throws {
        lock.withLock {
            guard let index = kept.folders.firstIndex(where: { $0.id == folderId }) else { return }
            kept.folders[index].canChange = canChange
        }
    }

    public func turn(on: Bool) async throws { lock.withLock { kept.on = on } }
}
#endif
