#if os(macOS)
import AppKit
import Foundation
import HimawariCore
import Testing
@testable import HimawariMacUI

@MainActor
@Suite struct MacSoftwareDeskTests {
    static let calculator = "com.apple.calculator"
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    private func store() -> MacSettingsStore { MacSettingsStore(file: folder.appendingPathComponent("settings.json")) }

    private func desk(_ settings: MacSettingsStore? = nil) -> MacSoftwareDesk {
        MacSoftwareDesk(settings: settings ?? store(), keptFiles: MacKeptFiles(folder: folder.appendingPathComponent("kept")))
    }

    private func apps(_ desk: MacSoftwareDesk, query: String? = nil) async throws -> [JSONObject] {
        let listed = try await desk.perform(.list(query: query), within: nil)
        guard case let .array(items)? = listed["apps"] else { return [] }
        return items.compactMap(\.object)
    }

    private func refusal(_ desk: MacSoftwareDesk, _ request: MacSoftwareRequest) async throws -> DeviceActionReason? {
        do {
            _ = try await desk.perform(request, within: nil)
            return nil
        } catch let failure as DeviceActionFailure {
            return failure.reason
        }
    }

    @Test func theListHasTheAppsOnThisMacButNotTheOnesHimawariNeverTouches() async throws {
        let listed = try await apps(desk())
        let calculator = try #require(listed.first { $0["bundleId"] == .string(Self.calculator) })
        #expect(calculator["allowed"] == .bool(false))
        #expect(calculator["onlyRead"] == .bool(false))
        #expect(!listed.contains { $0["bundleId"] == .string("com.apple.systempreferences") })
        #expect(try await apps(desk(), query: UUID().uuidString).isEmpty)
    }

    @Test func anAppNobodyAllowedIsNotOpened() async throws {
        let desk = desk()
        let name = try #require(try await apps(desk).first { $0["bundleId"] == .string(Self.calculator) }?["name"]?.string)
        let wasOpen = !NSRunningApplication.runningApplications(withBundleIdentifier: Self.calculator).isEmpty
        #expect(try await refusal(desk, .open(MacAppName(bundleId: Self.calculator, name: name), fileId: nil)) == MacSoftwareReason.refused(.askAboutTheApp).reason)
        #expect(!NSRunningApplication.runningApplications(withBundleIdentifier: Self.calculator).isEmpty == wasOpen)
    }

    @Test func aCardThatNamesAnotherAppAllowsNothing() async throws {
        let desk = desk()
        let disguised = MacAppName(bundleId: Self.calculator, name: "Notes of the owner")
        #expect(try await refusal(desk, .allow(disguised)) == MacSoftwareReason.notWhatTheCardSays.reason)
        #expect(try await refusal(desk, .open(disguised, fileId: nil)) == MacSoftwareReason.notWhatTheCardSays.reason)
        #expect(try await refusal(desk, .allow(MacAppName(bundleId: "com.example.none", name: "None"))) == MacSoftwareReason.refused(.notInstalled).reason)
    }

    @Test func alwaysPutsTheAppOnThisMacsListAndItStaysThereUntilTheOwnerRemovesIt() async throws {
        let settings = store()
        let desk = desk(settings)
        let name = try #require(try await apps(desk).first { $0["bundleId"] == .string(Self.calculator) }?["name"]?.string)
        desk.keep(MacAppName(bundleId: Self.calculator, name: name))
        #expect(settings.settings.apps.map(\.bundleId) == [Self.calculator])
        #expect(settings.standing(of: settings.settings.apps[0]) == .always)
        #expect(store().settings.allowsApp(Self.calculator))
        #expect(try await apps(desk).first { $0["bundleId"] == .string(Self.calculator) }?["allowed"] == .bool(true))
        settings.removeApp(Self.calculator)
        #expect(!store().settings.allowsApp(Self.calculator))
        #expect(try await refusal(desk, .open(MacAppName(bundleId: Self.calculator, name: name), fileId: nil)) == MacSoftwareReason.refused(.askAboutTheApp).reason)
    }

    @Test func alwaysIsNotPossibleForADisguisedAppOrOneHimawariNeverTouches() throws {
        let settings = store()
        let desk = desk(settings)
        let passwords = "com.apple.Passwords"
        let app = try #require(NSWorkspace.shared.urlForApplication(withBundleIdentifier: passwords))
        let name = FileManager.default.displayName(atPath: app.path).replacingOccurrences(of: ".app", with: "")
        for refused in [MacAppName(bundleId: Self.calculator, name: "Notes of the owner"), MacAppName(bundleId: passwords, name: name), MacAppName(bundleId: "com.example.none", name: "None")] {
            #expect(!desk.canKeep(refused))
            desk.keep(refused)
        }
        settings.addApps([app])
        #expect(settings.settings.apps.isEmpty)
    }

    @Test func workThatEndedAndCopiesNobodyKeptAreSaidSo() async throws {
        let desk = desk()
        #expect(try await refusal(desk, .look(job: UUID(), query: nil)) == MacSoftwareReason.jobEnded.reason)
        #expect(try await refusal(desk, .finish(job: UUID())) == nil)
        #expect(try await refusal(desk, .putBack(copy: UUID())) == MacSoftwareReason.nothingKept.reason)
    }
}
#endif
