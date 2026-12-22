import Foundation
import HimawariCore
import HimawariDesign
import Observation

public struct PermissionState: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let purpose: String
    public let settingsPath: String
    public let status: DevicePermissionStatus
}

@MainActor
@Observable
public final class DeviceActionsModel {
    public internal(set) var pending: [PendingApproval] = []
    public internal(set) var handled: [PendingApproval] = []
    public internal(set) var recent: [DeviceActionView] = []
    public internal(set) var permissions: [PermissionState] = []
    public internal(set) var sourceNames: [String: String] = [:]
    public internal(set) var permissionOfAction: [String: String] = [:]
    public internal(set) var approvalsAvailable = true
    public internal(set) var allowanceDays: Int?
    public internal(set) var busy: Set<String> = []
    public internal(set) var problem: String?
    public let waiting: WaitingStore
    public let abilityStore: AbilitiesStore

    @ObservationIgnored private let api: DeviceAPI?
    @ObservationIgnored private let executor: DeviceActionExecutor?
    @ObservationIgnored private let confirm: DeviceKeySigner?
    @ObservationIgnored private let store: LocalStore?
    @ObservationIgnored private var sources: [String: DevicePermission] = [:]
    @ObservationIgnored private var running: Task<Void, Never>?

    static let recentWindow: TimeInterval = 24 * 3600

    public init(api: DeviceAPI, executor: DeviceActionExecutor, confirm: DeviceKeySigner, store: LocalStore) {
        self.api = api
        self.executor = executor
        self.confirm = confirm
        self.store = store
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirm))
        waiting = WaitingStore(gateway: gateway)
        abilityStore = AbilitiesStore(gateway: gateway) { api.http.currentCredentials?.deviceId }
    }

    init(pending: [PendingApproval], handled: [PendingApproval], recent: [DeviceActionView], abilityStore: AbilitiesStore, permissions: [PermissionState], sourceNames: [String: String] = [:], permissionOfAction: [String: String] = [:], allowanceDays: Int? = nil, waiting: WaitingStore? = nil) {
        api = nil
        executor = nil
        confirm = nil
        store = nil
        self.pending = pending
        self.handled = handled
        self.recent = recent
        self.abilityStore = abilityStore
        self.permissions = permissions
        self.sourceNames = sourceNames
        self.permissionOfAction = permissionOfAction
        self.allowanceDays = allowanceDays
        self.waiting = waiting ?? WaitingStore(snapshot: nil)
    }

    public var waitingCount: Int { waiting.count ?? pending.count }

    public func source(of approval: PendingApproval) -> String? {
        sourceNames[approval.intent.operation]
    }

    public func deviceActionsChanged() {
        guard let executor else { return }
        running?.cancel()
        running = Task { [weak self] in
            await executor.run()
            await self?.refresh()
        }
    }

    public func refresh() async {
        await waiting.load()
        await abilityStore.load()
        guard let api else { return }
        await refreshPermissions()
        do {
            pending = try await api.approvals(status: .pending)
            approvalsAvailable = true
        } catch DeviceAPIError.server(let status, _, _, _) where status == 404 || status == 503 {
            approvalsAvailable = false
        } catch {}
        if let views = try? await api.actionViews(finishedSince: api.http.correctedNow.addingTimeInterval(-Self.recentWindow)) {
            recent = views.sorted { $0.updatedAt > $1.updatedAt }
        }
        allowanceDays = try? await api.allowanceDays()
    }

    public func accessState(_ permission: PermissionState) -> SenseState? {
        guard abilityStore.abilities != nil else { return nil }
        let anyAllowed = abilities(under: permission.id).contains { $0.choice != .never }
        return SenseStateRule.state(permission: permission.status, anyAbilityAllowed: anyAllowed)
    }

    func abilities(under permissionId: String) -> [DeviceAbility] {
        (abilityStore.abilities ?? []).filter { permissionOfAction[$0.action] == permissionId }
    }

    var abilitiesWithoutPermission: [DeviceAbility] {
        let known = Set(permissions.map(\.id))
        return (abilityStore.abilities ?? []).filter { ability in permissionOfAction[ability.action].map { !known.contains($0) } ?? true }
    }

    func usableAbilities(under permissionId: String) -> [DeviceAbility] {
        guard permissions.first(where: { $0.id == permissionId })?.status == .authorized else { return [] }
        return abilities(under: permissionId)
    }

    public func loadHandled() async {
        await waiting.loadHandled()
        guard let api, approvalsAvailable else { return }
        var all: [PendingApproval] = []
        for status in [ApprovalStatus.approved, .denied, .expired] {
            all += (try? await api.approvals(status: status)) ?? []
        }
        handled = all.sorted { ($0.decidedAt ?? $0.requestedAt) > ($1.decidedAt ?? $1.requestedAt) }
    }

    public func refreshPermissions() async {
        guard let executor else { return }
        var states: [PermissionState] = []
        for permission in await executor.permissions() {
            sources[permission.id] = permission
            states.append(PermissionState(
                id: permission.id,
                name: permission.name.localized(),
                purpose: permission.purpose.localized(),
                settingsPath: permission.settingsPath.localized(),
                status: await permission.status()
            ))
        }
        permissions = states
        let names = Dictionary(uniqueKeysWithValues: states.map { ($0.id, $0.name) })
        let ids = await executor.permissionIds()
        permissionOfAction = ids
        sourceNames = ids.compactMapValues { names[$0] }
    }

    public func request(_ permissionId: String) async {
        guard let permission = sources[permissionId] else { return }
        _ = await permission.request()
        await refreshPermissions()
        deviceActionsChanged()
    }

    public func respond(_ approval: PendingApproval, approved: Bool, allowFor: ApprovalAllowFor = .once) async {
        guard let api, !busy.contains(approval.id) else { return }
        busy.insert(approval.id)
        defer { busy.remove(approval.id) }
        problem = nil
        do {
            let reply = try await api.respond(to: approval, approved: approved, allowFor: allowFor, days: allowanceDays, confirm: confirm, reason: approval.title)
            if approved && approval.recentAuthenticationRequired { Haptics.shared.report(.faceIDSucceeded) }
            if reply == .changed { problem = DeviceActionsText.changed }
            if reply == .allowanceNotSaved { problem = DeviceActionsText.allowanceNotSaved }
            pending.removeAll { $0.id == approval.id }
        } catch {
            if approved && approval.recentAuthenticationRequired { Haptics.shared.report(.faceIDFailed) }
            problem = DeviceActionsText.notSent
        }
        await refresh()
    }

    public func handBack(runId: String) async {
        await refresh()
        guard let approval = pending.first(where: { $0.intent.runId == runId && $0.display?.handOver != nil }) else { return }
        await respond(approval, approved: true)
    }

    public func signIn(_ approval: PendingApproval, values: [BrowserSignInField: String]) async -> BrowserSignInOutcome? {
        guard let api, !busy.contains(approval.id) else { return nil }
        busy.insert(approval.id)
        let outcome: BrowserSignInOutcome
        do {
            outcome = try await api.browserSignIn(threadId: approval.intent.threadId, values: values)
        } catch {
            busy.remove(approval.id)
            return nil
        }
        busy.remove(approval.id)
        if case .filled = outcome { await respond(approval, approved: true) }
        return outcome
    }

    #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
    func saveLogin(host: String, values: [BrowserSignInField: String]) async {
        guard let api, let confirm else { return }
        let vault = VaultAssembly.model(api: api, confirmKey: confirm)
        await vault.load()
        let stored = Dictionary(uniqueKeysWithValues: values.map { ($0.key.rawValue, $0.value) })
        let item = VaultItemValues(name: host, kind: .login, origins: ["https://\(host)"], values: stored, backgroundAllowed: false)
        do {
            try await vault.add(item)
        } catch {
            problem = DeviceActionsText.loginNotSaved
        }
    }
    #endif

    public func undo(_ view: DeviceActionView) async {
        guard let api, view.undo == .available, !busy.contains(view.id) else { return }
        busy.insert(view.id)
        defer { busy.remove(view.id) }
        problem = nil
        do {
            let reply = try await api.undoAction(id: view.id, confirm: confirm, reason: view.detail.localized())
            if case .recorded = reply {} else { problem = DeviceActionsText.cannotUndo }
        } catch {
            problem = DeviceActionsText.notSent
        }
        await refresh()
    }

    func choose(_ ability: DeviceAbility, _ choice: DeviceAbilityChoice) async {
        await abilityStore.choose(ability, choice)
        deviceActionsChanged()
    }
}
