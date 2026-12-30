#if os(macOS)
import AppKit
import HimawariCore
import HimawariFiles
import HimawariManage

@MainActor
final class MacSoftwareDesk {
    private struct Work {
        let id = UUID()
        let app: MacAppName
        let job: MacSoftwareJob
    }

    static let restsAfter = Duration.seconds(2 * 60)
    static let endsAfter = Duration.seconds(30 * 60)
    static let copiesLast = TimeInterval(30 * 24 * 60 * 60)
    static let headRoom = 600

    private let settings: MacSettingsStore
    private let keptFiles: MacKeptFiles
    private let files: FolderFiles?
    private var allowedOnce: [String: ContinuousClock.Instant] = [:]
    private var work: Work?
    private var quiet: Task<Void, Never>?

    init(settings: MacSettingsStore, keptFiles: MacKeptFiles, files: FolderFiles? = DeviceFiles.shared) {
        self.settings = settings
        self.keptFiles = keptFiles
        self.files = files
    }

    static func forThisMac(_ settings: MacSettingsStore) -> MacSoftwareDesk? {
        guard let folder = MacSettingsStore.defaultFile?.deletingLastPathComponent().appendingPathComponent("kept-files", isDirectory: true) else { return nil }
        return MacSoftwareDesk(settings: settings, keptFiles: MacKeptFiles(folder: folder))
    }

    func perform(_ request: MacSoftwareRequest, within limit: Int?) async throws -> JSONObject {
        quiet?.cancel()
        defer { waitForQuiet() }
        do {
            return try await answer(request, within: limit)
        } catch let problem as MacSoftwareProblem {
            throw DeviceActionFailure(reason(for: problem, request).reason)
        } catch let problem as MacKeptFileProblem {
            throw DeviceActionFailure(Self.reason(for: problem).reason)
        }
    }

    private func answer(_ request: MacSoftwareRequest, within limit: Int?) async throws -> JSONObject {
        switch request {
        case let .list(query): return list(query, within: limit)
        case let .allow(app): return try allow(app)
        case let .open(app, fileId): return try await open(app, file: try await place(of: fileId), within: limit)
        case let .look(id, query):
            let work = try working(id)
            return Self.shown(try await work.job.look(work.app.bundleId), of: work.id, matching: query, within: limit)
        case let .step(request): return try await take(request)
        case let .finish(id):
            if let work, work.id == id {
                self.work = nil
                _ = await work.job.finish()
            }
            return ["finished": .bool(true)]
        case let .putBack(copy):
            if let work, work.job.keeps(copy) {
                self.work = nil
                _ = await work.job.finish()
            }
            try keptFiles.putBack(copy)
            return ["putBack": .bool(true)]
        }
    }

    private func list(_ query: String?, within limit: Int?) -> JSONObject {
        let gate = MacSoftwareGate(himawari: Bundle.main.bundleIdentifier)
        let apps = Self.installed().compactMap { app -> (name: String, item: JSONObject)? in
            guard let registration = MacAppRegistration(app: app), gate.neverUses(registration) == nil else { return nil }
            let name = Self.name(of: app)
            guard query.map({ name.localizedCaseInsensitiveContains($0) || registration.bundleId.localizedCaseInsensitiveContains($0) }) ?? true else { return nil }
            return (name, [
                "bundleId": .string(registration.bundleId),
                "name": .string(name),
                "allowed": .bool(settings.settings.allowsApp(registration.bundleId)),
                "onlyRead": .bool(registration.kind == .terminal),
            ])
        }
        return DeviceActionListing.fit(apps.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.map(\.item), as: "apps", within: limit)
    }

    private func allow(_ app: MacAppName) throws -> JSONObject {
        let registration = try registration(of: app)
        if let never = MacSoftwareGate(himawari: Bundle.main.bundleIdentifier).neverUses(registration) { throw MacSoftwareProblem.refused(never) }
        allowedOnce[app.bundleId] = .now
        return ["allowed": .bool(true)]
    }

    func canKeep(_ app: MacAppName) -> Bool {
        guard let registration = try? registration(of: app) else { return false }
        return MacSoftwareGate(himawari: Bundle.main.bundleIdentifier).neverUses(registration) == nil
    }

    func keep(_ app: MacAppName) {
        guard canKeep(app), let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app.bundleId) else { return }
        settings.addApps([url])
    }

    var keeper: MacAppKeeper {
        MacAppKeeper(
            canKeep: { [weak self] in self?.canKeep(MacAppName(bundleId: $0.bundleId, name: $0.name)) ?? false },
            keep: { [weak self] in self?.keep(MacAppName(bundleId: $0.bundleId, name: $0.name)) }
        )
    }

    private func place(of fileId: String?) async throws -> URL? {
        guard let fileId else { return nil }
        guard let files else { throw DeviceActionFailure(.notSupported) }
        guard let place = try await DeviceFiles.aside({ try files.changeablePlace(of: fileId) }) else { throw DeviceActionFailure(MacSoftwareReason.folderOnlyReads.reason) }
        return place
    }

    private func open(_ app: MacAppName, file: URL?, within limit: Int?) async throws -> JSONObject {
        if let work { throw DeviceActionFailure(MacSoftwareReason.busy(app: work.app.name).reason) }
        _ = try registration(of: app)
        keptFiles.forgetKept(before: Date().addingTimeInterval(-Self.copiesLast))
        let job = MacSoftwareJob(settings: { [settings] in settings.settings }, keptFiles: keptFiles)
        let work = Work(app: app, job: job)
        self.work = work
        do {
            if let since = allowedOnce[app.bundleId], ContinuousClock.now - since < Self.endsAfter { job.allowForThisJob(app.bundleId) }
            let view = try await job.open(app.bundleId, file: file)
            allowedOnce[app.bundleId] = nil
            return Self.shown(view, of: work.id, matching: nil, within: limit)
        } catch {
            self.work = nil
            _ = await job.finish()
            throw error
        }
    }

    private func take(_ request: MacStepRequest) async throws -> JSONObject {
        let work = try working(request.job)
        let step = try request.step(in: work.app, seen: work.job.elements)
        let change = request.consequence == .none ? try await work.job.change(step) : try await work.job.changeWithTheOwnersYes(step)
        var done: JSONObject = [:]
        if let copy = change.copy { done["copy"] = .string(copy.uuidString) }
        if let before = change.textBefore { done["before"] = .string(String(before.prefix(MacElement.longestValue))) }
        if let effect = change.effect { done["effect"] = .string(effect) }
        return done
    }

    private func working(_ id: UUID) throws -> Work {
        guard let work, work.id == id else { throw DeviceActionFailure(MacSoftwareReason.jobEnded.reason) }
        return work
    }

    private func registration(of app: MacAppName) throws -> MacAppRegistration {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app.bundleId), let registration = MacAppRegistration(app: url) else {
            throw MacSoftwareProblem.refused(.notInstalled)
        }
        guard Self.name(of: url) == app.name else { throw DeviceActionFailure(MacSoftwareReason.notWhatTheCardSays.reason) }
        return registration
    }

    private func waitForQuiet() {
        guard let work else { return }
        quiet = Task { [weak self] in
            do {
                try await Task.sleep(for: Self.restsAfter)
                await work.job.rest()
                try await Task.sleep(for: Self.endsAfter - Self.restsAfter)
            } catch { return }
            guard let self, self.work?.id == work.id else { return }
            self.work = nil
            _ = await work.job.finish()
        }
    }

    private func reason(for problem: MacSoftwareProblem, _ request: MacSoftwareRequest) -> MacSoftwareReason {
        switch problem {
        case let .refused(decision): return .refused(decision)
        case .systemPermissionMissing:
            guard case let .open(app, _) = request else { return .systemPermissionMissing(app: work?.app.name ?? "") }
            _ = MacControlGrant.allows(app.bundleId, asking: true)
            return .systemPermissionMissing(app: app.name)
        case .ownerIsUsingTheApp: return .ownerIsUsingTheApp
        case .ownerKeepsTyping: return .ownerKeepsTyping
        case .noWindow: return .noWindow
        case .lookAgain: return .lookAgain
        case .failed: return .appDidNotTakeIt
        }
    }

    private static func reason(for problem: MacKeptFileProblem) -> MacSoftwareReason {
        switch problem {
        case .notAFile, .notKept: .nothingKept
        case .notFinished: .endedHalfway
        case .changedSince: .changedSince
        }
    }

    private static func shown(_ view: MacSoftwareView, of job: UUID, matching query: String?, within limit: Int?) -> JSONObject {
        let elements = view.elements.filter { element in
            element.tellsSomething && (query.map(element.says) ?? true)
        }
        var shown = DeviceActionListing.fit(elements.map(\.listed), as: "elements", within: limit.map { $0 - headRoom })
        shown["job"] = .string(job.uuidString)
        shown["canPutBack"] = .bool(view.document != nil)
        if let title = view.title { shown["title"] = .string(String(title.prefix(MacElement.longestLabel))) }
        return shown
    }

    private static func name(of app: URL) -> String {
        FileManager.default.displayName(atPath: app.path).replacingOccurrences(of: ".app", with: "")
    }

    private static func installed() -> [URL] {
        let places = [FileManager.SearchPathDirectory.applicationDirectory, .adminApplicationDirectory].flatMap {
            FileManager.default.urls(for: $0, in: .allDomainsMask)
        }
        return places.flatMap { place in
            (try? FileManager.default.contentsOfDirectory(at: place, includingPropertiesForKeys: nil)) ?? []
        }.filter { $0.pathExtension == "app" }
    }
}
#endif
