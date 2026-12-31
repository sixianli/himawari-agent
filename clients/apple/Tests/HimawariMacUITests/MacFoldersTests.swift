#if os(macOS)
import Foundation
import HimawariCore
import HimawariFiles
@testable import HimawariMacUI
import Testing

@MainActor
@Suite struct MacFoldersTests {
    private struct Place {
        let root: URL
        let settings: URL
        let keeper: FolderKeeper

        init() throws {
            root = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-\(UUID().uuidString)")
            settings = root.appendingPathComponent("settings.json")
            let kept = root.appendingPathComponent("kept")
            try FileManager.default.createDirectory(at: kept, withIntermediateDirectories: true)
            keeper = FolderKeeper(files: FolderFiles(directory: kept, door: .chosen, reader: DocumentReader()))
        }

        func folder(_ name: String) throws -> URL {
            let url = root.appendingPathComponent(name)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
    }

    private struct Former: Encodable {
        struct Folder: Encodable {
            let id: String
            let path: String
            let access: String
        }

        let apps: [AppGrant] = []
        let seesFrontmost = true
        let seesMessages = false
        let shortcut = KeyShortcut.optionSpace
        let folders: [Folder]
    }

    @Test func aChosenFolderIsReallyKeptAndToldToTheServer() async throws {
        let place = try Place()
        let store = MacSettingsStore(file: place.settings, keeper: place.keeper)
        await store.addFolders([try place.folder("工作")])
        #expect(store.folders.map(\.name) == ["工作"])
        #expect(store.sources?.folders == [MacSources.Folder(name: "工作", canChange: false)])
        let id = try #require(store.folders.first?.id)
        await store.setCanChange(true, of: id)
        #expect(try await place.keeper.chosen().folders.map(\.canChange) == [true])
        await store.removeFolder(id)
        #expect(store.folders.isEmpty)
        #expect(try await place.keeper.chosen().folders.isEmpty)
    }

    @Test func aFolderThatIsGoneStaysListedWithoutAPath() async throws {
        let place = try Place()
        let gone = try place.folder("旧项目")
        let store = MacSettingsStore(file: place.settings, keeper: place.keeper)
        await store.addFolders([gone])
        try FileManager.default.removeItem(at: gone)
        await store.loadFolders()
        #expect(store.folders.map(\.name) == ["旧项目"])
        #expect(store.folders.first?.path == nil)
    }

    @Test func foldersChosenBeforeTheyWorkedComeOverOnce() async throws {
        let place = try Place()
        let former = Former(folders: [
            .init(id: "w", path: try place.folder("工作").path, access: "read"),
            .init(id: "d", path: try place.folder("下载").path, access: "readWrite"),
        ])
        try JSONEncoder().encode(former).write(to: place.settings)
        let store = MacSettingsStore(file: place.settings, keeper: place.keeper)
        while !store.foldersLoaded { await Task.yield() }
        #expect(store.sources?.folders == [MacSources.Folder(name: "工作", canChange: false), MacSources.Folder(name: "下载", canChange: true)])
        for folder in store.folders { await store.removeFolder(folder.id) }
        let again = MacSettingsStore(file: place.settings, keeper: place.keeper)
        while !again.foldersLoaded { await Task.yield() }
        #expect(again.folders.isEmpty)
    }

    @Test func turningMessagesOffReachesTheSearchAtOnce() {
        let store = MacSettingsStore(demo: MacAccessSettings(seesMessages: true))
        #expect(store.messagesSwitch.isOn)
        #expect(store.sources?.messages == .on)
        store.setSeesMessages(false)
        #expect(!store.messagesSwitch.isOn)
        #expect(store.sources?.messages == .off)
    }

    @Test func messagesWithoutFullDiskAccessAreToldApartFromSwitchedOff() {
        let store = MacSettingsStore(demo: MacAccessSettings(seesMessages: true), messagesReadable: false)
        #expect(store.sources?.messages == .notAllowed)
    }
}
#endif
