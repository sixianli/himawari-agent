import Foundation
import HimawariCore
import HimawariDesign
import Observation

public struct AccessLine: Codable, Sendable, Equatable, Identifiable {
    enum Outcome: String, Codable, Sendable {
        case allowed
        case refused
        case chosen
        case asked
        case connected
        case notConnected
    }

    public let id: String
    public let runId: String
    let name: String
    let outcome: Outcome

    var text: String { L.format("access.line.\(outcome.rawValue)", name) }
    var icon: IconName { [.refused, .notConnected].contains(outcome) ? .x : .check }
}

enum AccessPlace: Equatable {
    case here(DeviceAccessStep?)
    case onDevice(String)
    case signIn
    case anywhere
}

@MainActor
@Observable
public final class AccessAsks {
    struct Now: Equatable {
        let name: String
        let settingsPath: String
        let step: DeviceAccessStep?
        let authorized: Bool
    }

    static let fileName = "access-answers"
    static let most = 50
    static let triedAgainAfter: TimeInterval = 20

    fileprivate(set) var now: [String: Now]
    private(set) var lines: [AccessLine]
    var asking: Set<String> = []
    @ObservationIgnored fileprivate var sources: [String: DevicePermission] = [:]
    @ObservationIgnored fileprivate var leftFor: Set<String> = []
    @ObservationIgnored private var tried: [String: Date] = [:]
    @ObservationIgnored private let store: LocalStore?
    @ObservationIgnored let deviceId: () -> String?
    @ObservationIgnored let signIns: AccessSignIns?
    @ObservationIgnored public var folders: (any FolderKeeping)?
    @ObservationIgnored public var foldersChanged: (() -> Void)?

    init(store: LocalStore?, now: [String: Now] = [:], lines: [AccessLine] = [], signIns: AccessSignIns? = nil, deviceId: @escaping () -> String?) {
        self.store = store
        self.now = now
        self.deviceId = deviceId
        self.signIns = signIns
        self.lines = store?.read(Self.fileName).flatMap { try? JSONDecoder().decode([AccessLine].self, from: $0) } ?? lines
    }

    func lines(in runId: String) -> [AccessLine] { lines.filter { $0.runId == runId } }

    fileprivate func keep(_ line: AccessLine) {
        lines = Array((lines.filter { $0.id != line.id } + [line]).suffix(Self.most))
        guard let store, let data = try? JSONEncoder().encode(lines) else { return }
        try? store.write(Self.fileName, data)
    }

    func mayTry(_ approvalId: String, at date: Date = Date()) -> Bool {
        if let before = tried[approvalId], date.timeIntervalSince(before) < Self.triedAgainAfter { return false }
        tried[approvalId] = date
        return true
    }

    func read(_ permissions: [DevicePermission]) async {
        var found: [String: Now] = [:]
        for permission in permissions {
            sources[permission.id] = permission
            let status = await permission.status()
            found[permission.id] = Now(
                name: permission.name.localized(),
                settingsPath: permission.settingsPath.localized(),
                step: permission.step(from: status),
                authorized: status == .authorized
            )
        }
        if now != found { now = found }
    }
}

extension DeviceActionsModel {
    func accessPlace(_ approval: PendingApproval) -> AccessPlace {
        guard let ask = approval.display?.accessAsk else { return .anywhere }
        if connectTarget(approval) != nil { return .signIn }
        guard let deviceId = ask.deviceId else { return .anywhere }
        guard deviceId == access.deviceId() else { return .onDevice(ask.deviceName) }
        return .here(access.now[ask.access]?.step)
    }

    func accessNote(_ approval: PendingApproval) -> String? {
        guard let ask = approval.display?.accessAsk else { return nil }
        switch accessPlace(approval) {
        case .here(.settings): return access.now[ask.access].map { L.format("access.inSettings", $0.settingsPath) }
        case .here(.health): return L.text("access.inHealth")
        case let .onDevice(name): return L.format("access.onDevice", name)
        case .here, .anywhere, .signIn: return nil
        }
    }

    func systemAsksFirst(_ approval: PendingApproval) -> String? {
        permissionToAsk(approval).flatMap { access.now[$0]?.name }
    }

    private func permissionToAsk(_ approval: PendingApproval) -> String? {
        guard approval.display?.accessAsk == nil,
              let targets = approval.intent.targetRefs,
              let deviceId = access.deviceId(), targets.contains(deviceId),
              let permissionId = targets.lazy.compactMap({ self.permissionOfAction[$0] }).first,
              access.now[permissionId]?.step == .systemAsks
        else { return nil }
        return permissionId
    }

    func askSystem(before approval: PendingApproval) async {
        guard let permissionId = permissionToAsk(approval), let permission = access.sources[permissionId] else { return }
        if await permission.request() != .authorized { await executor?.ownerRefused(permissionId) }
        await refreshPermissions()
    }

    func give(_ approval: PendingApproval) async {
        guard let ask = approval.display?.accessAsk, !access.asking.contains(approval.id) else { return }
        if ask.deviceId != nil, access.sources[ask.access] == nil { await refreshPermissions() }
        guard ask.deviceId != nil, executor != nil else {
            await respond(approval, approved: true)
            return
        }
        guard let permission = access.sources[ask.access] else { return }
        access.asking.insert(approval.id)
        defer { access.asking.remove(approval.id) }
        let before = await permission.status()
        let after = before == .authorized ? before : await permission.request()
        await refreshPermissions()
        if after == .authorized {
            await settle(approval, permission.outcomeIsHidden ? .asked : .allowed, name: permission.name.localized())
        } else if after == .denied, before == .notDetermined {
            await settle(approval, .refused, name: permission.name.localized())
        }
    }

    func chose(_ folder: URL, for approval: PendingApproval) async {
        guard let folders = access.folders, !access.asking.contains(approval.id) else { return }
        access.asking.insert(approval.id)
        defer { access.asking.remove(approval.id) }
        let name = Self.folderName(folder)
        do {
            try await folders.choose(folder) { place in
                if case let .named(named) = place { named } else { name ?? M.phoneFolderName(place) }
            }
        } catch {
            return note(M.phoneFolderProblem(.notAdded), on: approval)
        }
        access.foldersChanged?()
        let added = (try? await folders.chosen())?.folders.last?.name
        await refreshPermissions()
        await settle(approval, .chosen, name: added ?? folder.lastPathComponent)
    }

    private nonisolated static func folderName(_ folder: URL) -> String? {
        #if os(macOS)
        FileManager.default.displayName(atPath: folder.path)
        #else
        nil
        #endif
    }

    func folderNotChosen(_ error: Error, for approval: PendingApproval) {
        guard (error as? CocoaError)?.code != .userCancelled else { return }
        note(M.phoneFolderProblem(.notAdded), on: approval)
    }

    func leavesApp(for approval: PendingApproval) {
        access.leftFor.insert(approval.id)
    }

    func settle(_ approval: PendingApproval, _ outcome: AccessLine.Outcome, name: String) async {
        guard await respond(approval, approved: ![.refused, .notConnected].contains(outcome)) else { return }
        access.leftFor.remove(approval.id)
        access.keep(AccessLine(id: approval.id, runId: approval.intent.runId, name: name, outcome: outcome))
    }

    private func readAgainWhatWasChangedInSettings() async {
        let left = pending.filter { access.leftFor.contains($0.id) }.compactMap { $0.display?.accessAsk?.access }
        for permission in Set(left).compactMap({ access.sources[$0] }) { _ = await permission.statusAfterSettings() }
        if !left.isEmpty { await refreshPermissions() }
    }

    func settleGiven() async {
        await readAgainWhatWasChangedInSettings()
        for approval in pending {
            guard let ask = approval.display?.accessAsk, let deviceId = ask.deviceId, deviceId == access.deviceId(),
                  access.now[ask.access]?.authorized == true, let permission = access.sources[ask.access],
                  !access.asking.contains(approval.id), !busy.contains(approval.id),
                  await changedSinceAsked(approval, permission), access.mayTry(approval.id)
            else { continue }
            await settle(approval, permission.outcomeIsHidden ? .asked : .allowed, name: permission.name.localized())
        }
    }

    private func changedSinceAsked(_ approval: PendingApproval, _ permission: DevicePermission) async -> Bool {
        guard permission.canGiveMore else { return true }
        if access.leftFor.contains(approval.id) { return true }
        return await executor?.alreadyGivenWhenAsked(permission.id) == false
    }
}
