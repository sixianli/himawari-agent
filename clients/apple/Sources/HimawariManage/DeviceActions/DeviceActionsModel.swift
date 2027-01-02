import Accessibility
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

public struct ApprovalNotice: Equatable, Sendable {
    public let runId: String
    public let text: String
}

@MainActor
@Observable
public final class DeviceActionsModel {
    public internal(set) var pending: [PendingApproval] = []
    public internal(set) var handled: [PendingApproval] = []
    public internal(set) var permissions: [PermissionState] = []
    public internal(set) var sourceNames: [String: String] = [:]
    public internal(set) var permissionOfAction: [String: String] = [:]
    public internal(set) var readOnlyActions: Set<String> = []
    public internal(set) var approvalsAvailable = true
    public internal(set) var allowanceDays: Int?
    public internal(set) var busy: Set<String> = []
    public internal(set) var problem: String?
    public private(set) var agreedLogins = VaultAgreedLogins()
    public private(set) var notices: [String: ApprovalNotice] = [:]
    private var pendingRead = ReadPhase.loading
    private var handledRead = ReadPhase.loading
    public let waiting: WaitingStore
    public let abilityStore: AbilitiesStore
    public let access: AccessAsks

    typealias Send = @MainActor (_ approval: PendingApproval, _ answer: ApprovalAnswer, _ allowFor: ApprovalAllowFor, _ days: Int?, _ keptFiles: [String]) async throws -> ApprovalResponse

    @ObservationIgnored public let phoneCards: PhoneCards?
    @ObservationIgnored private let macApps: MacAppKeeper?
    @ObservationIgnored private let thisDevice: @MainActor () -> String?
    @ObservationIgnored private let api: DeviceAPI?
    @ObservationIgnored private let send: Send?
    #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
    typealias FillsPage = @MainActor (PasswordEntry) async -> PasswordFilled
    @ObservationIgnored var fillsPage: FillsPage?
    @ObservationIgnored var opensWithSaved: (@MainActor () async -> PasswordFilled)?
    #endif
    @ObservationIgnored let executor: DeviceActionExecutor?
    @ObservationIgnored private let confirm: DeviceKeySigner?
    @ObservationIgnored private let store: LocalStore?
    @ObservationIgnored private var sources: [String: DevicePermission] = [:]
    @ObservationIgnored private(set) var reading: Task<Void, Never>?
    @ObservationIgnored private var answered: Set<String> = []
    @ObservationIgnored private var runner: DeviceActionRunner?

    public init(api: DeviceAPI, executor: DeviceActionExecutor, confirm: DeviceKeySigner, store: LocalStore, macApps: MacAppKeeper? = nil) {
        self.api = api
        self.macApps = macApps
        thisDevice = { api.http.currentCredentials?.deviceId }
        phoneCards = PhoneCards(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirm)))
        self.executor = executor
        self.confirm = confirm
        self.store = store
        send = { approval, answer, allowFor, days, keptFiles in
            try await api.respond(to: approval, answer: answer, allowFor: allowFor, days: days, keptFiles: keptFiles, confirm: confirm, reason: approval.title)
        }
        let gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirm))
        waiting = WaitingStore(gateway: gateway)
        abilityStore = AbilitiesStore(gateway: gateway) { api.http.currentCredentials?.deviceId }
        access = AccessAsks(store: store) { api.http.currentCredentials?.deviceId }
        runner = DeviceActionRunner(executor: executor) { [weak self] in await self?.refresh() }
    }

    init(pending: [PendingApproval], handled: [PendingApproval], abilityStore: AbilitiesStore, permissions: [PermissionState], sourceNames: [String: String] = [:], permissionOfAction: [String: String] = [:], readOnlyActions: Set<String> = [], allowanceDays: Int? = nil, waiting: WaitingStore? = nil, send: Send? = nil, phoneCards: PhoneCards? = nil, macApps: MacAppKeeper? = nil, thisDevice: String? = nil, access: AccessAsks? = nil) {
        api = nil
        self.macApps = macApps
        self.thisDevice = { thisDevice }
        self.send = send
        self.phoneCards = phoneCards
        executor = nil
        confirm = nil
        store = nil
        self.pending = pending
        self.handled = handled
        self.abilityStore = abilityStore
        self.permissions = permissions
        self.sourceNames = sourceNames
        self.permissionOfAction = permissionOfAction
        self.readOnlyActions = readOnlyActions
        self.allowanceDays = allowanceDays
        self.waiting = waiting ?? WaitingStore(snapshot: nil)
        self.access = access ?? AccessAsks(store: nil) { nil }
        pendingRead = .loaded
        handledRead = .loaded
    }

    var pendingPhase: ReadPhase { pendingRead.and(waiting.phase) }
    var handledPhase: ReadPhase { handledRead.and(waiting.handledPhase) }

    func tryAgain() async {
        pendingRead.tryAgain()
        handledRead.tryAgain()
        waiting.tryAgain()
        await readAgain().value
        await loadHandled()
    }

    public var waitingCount: Int { waiting.count ?? pending.count }
    var knownWaitingCount: Int? { waiting.count ?? (pendingPhase == .loaded ? pending.count : nil) }

    public var runsToShow: Set<String> { Set(pending.map(\.intent.runId) + notices.values.map(\.runId) + access.lines.map(\.runId)) }

    func noticesWithoutRequest(in runId: String? = nil) -> [String] {
        let left = notices.filter { id, notice in
            !pending.contains { $0.id == id } && (runId == nil || notice.runId == runId)
        }
        return Set(left.values.map(\.text)).sorted()
    }

    public func source(of approval: PendingApproval) -> String? {
        sourceNames[approval.intent.operation]
    }

    public func deviceActionsChanged() {
        runner?.signal()
    }

    @discardableResult
    func readAgain() -> Task<Void, Never> {
        let task = Task { await refresh() }
        reading = task
        return task
    }

    public func refresh() async {
        async let waitingRead: Void = waiting.load()
        async let abilitiesRead: Void = abilityStore.load()
        guard let api else {
            _ = await (waitingRead, abilitiesRead)
            return
        }
        async let permissionsRead: Void = refreshPermissions()
        async let daysRead: Void = readAllowanceDays(api)
        await readPending(api)
        _ = await (waitingRead, abilitiesRead, permissionsRead, daysRead)
        await settleGiven()
    }

    private func readPending(_ api: DeviceAPI) async {
        do {
            let listed = try await api.approvals(status: .pending)
            pending = listed.filter { !answered.contains($0.id) }
            approvalsAvailable = true
            pendingRead.finish(true)
        } catch DeviceAPIError.server(let status, _, _) where status == 404 || status == 503 {
            approvalsAvailable = false
            pendingRead.finish(status == 404)
        } catch {
            pendingRead.finish(false)
        }
    }

    private func readAllowanceDays(_ api: DeviceAPI) async {
        if let days = try? await api.allowanceDays() { allowanceDays = days }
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

    func showsAbilities(under permissionId: String) -> Bool {
        permissions.first { $0.id == permissionId }.map { $0.status == .authorized } ?? true
    }

    func usableAbilities(under permissionId: String) -> [DeviceAbility] {
        showsAbilities(under: permissionId) ? abilities(under: permissionId) : []
    }

    public func loadHandled() async {
        async let waitingRead: Void = waiting.loadHandled()
        await readHandled()
        await waitingRead
    }

    private func readHandled() async {
        guard let api else { return }
        guard approvalsAvailable else {
            handledRead = pendingRead
            return
        }
        do {
            async let approved = api.approvals(status: .approved)
            async let denied = api.approvals(status: .denied)
            async let expired = api.approvals(status: .expired)
            handled = try await (approved + denied + expired).sorted { ($0.decidedAt ?? $0.requestedAt) > ($1.decidedAt ?? $1.requestedAt) }
            handledRead.finish(true)
        } catch {
            handledRead.finish(false)
        }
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
        await access.read(await executor.allPermissions())
        let names = Dictionary(uniqueKeysWithValues: states.map { ($0.id, $0.name) })
        let ids = await executor.permissionIds()
        permissionOfAction = ids
        readOnlyActions = await executor.readOnlyActions()
        sourceNames = ids.compactMapValues { names[$0] }
    }

    public func request(_ permissionId: String) async {
        guard let permission = sources[permissionId] else { return }
        _ = await permission.request()
        await refreshPermissions()
        deviceActionsChanged()
    }

    @discardableResult
    public func respond(_ approval: PendingApproval, approved: Bool, allowFor: ApprovalAllowFor = .once, keeping keptFiles: [String] = []) async -> Bool {
        await respond(approval, answer: approved ? .approved : .denied, allowFor: allowFor, keeping: keptFiles)
    }

    func choice(for app: PendingApproval.MacApp) -> MacAppChoice {
        guard let macApps, thisDevice() == app.deviceId else { return .onThatMac }
        return macApps.canKeep(app) ? .here : .onceOnly
    }

    @discardableResult
    func alwaysUse(_ app: PendingApproval.MacApp, answering approval: PendingApproval) async -> Bool {
        guard choice(for: app) == .here, await respond(approval, approved: true) else { return false }
        macApps?.keep(app)
        return true
    }

    @discardableResult
    public func ownerOpens(_ approval: PendingApproval) async -> Bool {
        await respond(approval, answer: .ownerOpens, allowFor: .once)
    }

    private func respond(_ approval: PendingApproval, answer: ApprovalAnswer, allowFor: ApprovalAllowFor, keeping keptFiles: [String] = []) async -> Bool {
        let approved = answer == .approved
        guard let send, !busy.contains(approval.id) else { return false }
        busy.insert(approval.id)
        problem = nil
        notices = notices.filter { id, _ in id != approval.id && pending.contains { $0.id == id } }
        if approved { await askSystem(before: approval) }
        let notice: String?
        do {
            let reply = try await send(approval, answer, allowFor, allowanceDays, keptFiles)
            if approved && approval.recentAuthenticationRequired { Haptics.shared.report(.faceIDSucceeded) }
            switch reply {
            case .recorded: notice = nil
            case .changed: notice = DeviceActionsText.changed
            case .allowanceNotSaved: notice = DeviceActionsText.allowanceNotSaved
            }
            if approved && reply != .changed { agreedLogins.add(approval, now: Date()) }
            remove(approval, answered: reply != .changed)
        } catch {
            if approved && approval.recentAuthenticationRequired { Haptics.shared.report(.faceIDFailed) }
            notice = DeviceActionsText.why(error)
        }
        if let notice { note(notice, on: approval) }
        busy.remove(approval.id)
        readAgain()
        return notice == nil
    }

    func note(_ text: String, on approval: PendingApproval) {
        notices[approval.id] = ApprovalNotice(runId: approval.intent.runId, text: text)
        AccessibilityNotification.Announcement(AttributedString(text)).post()
    }

    private func remove(_ approval: PendingApproval, answered settled: Bool) {
        if settled { answered.insert(approval.id) }
        guard pending.contains(where: { $0.id == approval.id }) else { return }
        pending.removeAll { $0.id == approval.id }
        if settled { waiting.oneFewer() }
    }

    func takeAgreedLogin(_ waiting: [VaultPendingRequest]) -> VaultPendingRequest? {
        agreedLogins.take(waiting, now: Date())
    }

    public func handBack(_ opening: BrowserLiveOpening) async {
        await refresh()
        guard let approval = Self.handOver(for: opening, in: pending) else { return }
        await respond(approval, approved: true)
    }

    static func handOver(for opening: BrowserLiveOpening, in pending: [PendingApproval]) -> PendingApproval? {
        let left = pending.filter { $0.display?.handOver != nil }
        if let card = opening.card { return left.first { $0.id == card } }
        guard let runId = opening.runId else { return nil }
        return left.filter { $0.intent.runId == runId }.max { $0.requestedAt < $1.requestedAt }
    }

    public func passwordAsk(in threadId: String) -> PendingApproval? {
        pending
            .filter { $0.intent.threadId == threadId && $0.asksForPassword }
            .max { $0.requestedAt < $1.requestedAt }
    }

    #if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
    enum PasswordFilled: Sendable {
        case filled(PasswordSaid)
        case refused(code: String)
        case notKept(PasswordRefusal)
    }

    func fill(_ approval: PendingApproval, entry: PasswordEntry) async -> PasswordFilled? {
        if let fillsPage {
            let filled = await fillsPage(entry)
            if case .filled = filled { await respond(approval, approved: true) }
            return filled
        }
        switch approval.display?.passwordAsk?.use {
        case PendingApproval.PasswordFor.file: return await openFile(approval, entry: entry)
        case PendingApproval.PasswordFor.vault: return await keepAsked(approval, entry: entry)
        default: return await signIn(approval, entry: entry)
        }
    }

    private func openFile(_ approval: PendingApproval, entry: PasswordEntry) async -> PasswordFilled? {
        guard let api, !busy.contains(approval.id) else { return nil }
        busy.insert(approval.id)
        let opening: PasswordOpening
        do {
            opening = try await api.open(approvalRequestId: approval.id, with: entry.password)
        } catch {
            busy.remove(approval.id)
            return nil
        }
        if case let .refused(code) = opening {
            busy.remove(approval.id)
            return .refused(code: code)
        }
        let saved = entry.keeps ? await save(entry, unsaved: DeviceActionsText.filePasswordNotSaved) : false
        return await settle(approval, saved ? .openedAndSaved : .opened, api: api)
    }

    func hasFilePasswords() async -> Bool {
        guard let api else { return opensWithSaved != nil }
        return (try? await api.vaultSnapshot())?.items.contains { $0.kind == .file } ?? false
    }

    func openWithSaved(_ approval: PendingApproval) async -> PasswordFilled? {
        if let opensWithSaved {
            let filled = await opensWithSaved()
            if case .filled = filled { await respond(approval, approved: true) }
            return filled
        }
        guard let api, let confirm, !busy.contains(approval.id) else { return nil }
        busy.insert(approval.id)
        let opening: PasswordOpening
        do {
            guard let requestId = try await api.askSavedPasswords(for: approval.id) else {
                busy.remove(approval.id)
                return .refused(code: "failed")
            }
            if let refusal = await agree(to: requestId, file: approval.display?.passwordAsk?.name ?? "", api: api, confirm: confirm) {
                busy.remove(approval.id)
                return .notKept(refusal)
            }
            opening = try await api.openWithSavedPasswords(approvalRequestId: approval.id, requestId: requestId)
        } catch {
            busy.remove(approval.id)
            return nil
        }
        if case let .refused(code) = opening {
            busy.remove(approval.id)
            return .refused(code: code)
        }
        return await settle(approval, .openedWithSaved, api: api)
    }

    private func agree(to requestId: String, file: String, api: DeviceAPI, confirm: DeviceKeySigner) async -> PasswordRefusal? {
        let vault = VaultAssembly.model(api: api, confirmKey: confirm)
        do {
            try await vault.approve(requestId, reason: M.vaultFileReason(file))
            Haptics.shared.report(.faceIDSucceeded)
            return nil
        } catch {
            Haptics.shared.report(.faceIDFailed)
            if let request = vault.request(requestId) { try? await vault.deny(request) }
            return VaultAssembly.message(error).map(PasswordRefusal.failed) ?? .cancelled
        }
    }

    private func keepAsked(_ approval: PendingApproval, entry: PasswordEntry) async -> PasswordFilled? {
        guard let api, let confirm, !busy.contains(approval.id) else { return nil }
        busy.insert(approval.id)
        if let refusal = await PasswordKeeper.keep(entry, api: api, confirmKey: confirm) {
            busy.remove(approval.id)
            return .notKept(refusal)
        }
        return await settle(approval, .saved, api: api)
    }

    private func settle(_ approval: PendingApproval, _ outcome: PasswordOutcome, api: DeviceAPI) async -> PasswordFilled {
        let said = await api.say(outcome, in: approval.intent.threadId)
        busy.remove(approval.id)
        await respond(approval, approved: true)
        return .filled(said)
    }

    private func signIn(_ approval: PendingApproval, entry: PasswordEntry) async -> PasswordFilled? {
        guard let api, let signIn = approval.display?.handOver?.signIn, !busy.contains(approval.id) else { return nil }
        let values = Dictionary(uniqueKeysWithValues: signIn.fields.map { ($0, $0 == .username ? entry.username : entry.password) })
        busy.insert(approval.id)
        let outcome: BrowserSignInOutcome
        do {
            outcome = try await api.browserSignIn(threadId: approval.intent.threadId, values: values)
        } catch {
            busy.remove(approval.id)
            return nil
        }
        if case let .refused(code) = outcome {
            busy.remove(approval.id)
            return .refused(code: code)
        }
        let saved = entry.keeps ? await save(entry, unsaved: DeviceActionsText.loginNotSaved) : false
        return await settle(approval, saved ? .filledAndSaved : .filled, api: api)
    }

    private func save(_ entry: PasswordEntry, unsaved: String) async -> Bool {
        guard let api, let confirm else { return false }
        let refusal = await PasswordKeeper.keep(entry, api: api, confirmKey: confirm)
        if refusal != nil { problem = unsaved }
        return refusal == nil
    }
    #endif

    func choose(_ ability: DeviceAbility, _ choice: DeviceAbilityChoice) async {
        await abilityStore.choose(ability, choice)
        deviceActionsChanged()
    }
}
