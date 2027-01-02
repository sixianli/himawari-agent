import Foundation
import HimawariChat
import HimawariCore
import HimawariActions
import HimawariDesign
import HimawariFiles
#if os(iOS)
import HimawariListen
#endif
import HimawariListenUI
import HimawariManage
import HimawariSenses
import HimawariShare
import Observation
#if canImport(UIKit)
import UIKit
#endif
#if canImport(UserNotifications)
import UserNotifications
#endif
#if canImport(os)
import os
#endif

public enum AppPhase: Equatable {
    case signedOut(SignInProblem?)
    case signingIn
    case active
}

@MainActor
@Observable
public final class AppModel {
    #if canImport(UIKit)
    static let imageFitter: ImageFitting? = UIKitImageFitter()
    #else
    static let imageFitter: ImageFitting? = nil
    #endif

    public private(set) var phase: AppPhase = .signedOut(nil)
    public private(set) var serverOrigin: URL?
    public private(set) var signInInfo: SignInInfo?
    public private(set) var account: AccountState?
    public private(set) var accountErased = false
    public private(set) var setupProblem: SignInProblem?
    public private(set) var chat: ChatStore?
    public private(set) var actions: DeviceActionsModel?
    public private(set) var phoneFolders: PhoneFoldersStore?
    @ObservationIgnored public private(set) var macSources: MacSourcesReporter?
    @ObservationIgnored private let findsMessages: @Sendable () -> Bool
    @ObservationIgnored private let turnOnMessages: @Sendable () async -> Void
    @ObservationIgnored public var onFoldersChanged: (() -> Void)?
    public private(set) var configuration: DeviceConfiguration?
    public private(set) var senses: SensesModel?
    #if os(iOS)
    private(set) var voiceCalls: VoiceCallHost?
    #endif
    @ObservationIgnored private var reports: AppReporter?
    @ObservationIgnored private var timeZones: DeviceTimeZoneReporter?
    @ObservationIgnored private var foreground = false
    @ObservationIgnored private var onScreen = false
    #if canImport(MetricKit) && (os(iOS) || os(macOS))
    @ObservationIgnored private var diagnostics: AppDiagnosticsSubscriber?
    #endif

    @ObservationIgnored public let api: DeviceAPI
    public var confirmKey: DeviceKeySigner { keys.signer(.confirm) }
    public var passkeyCeremony: PasskeyCeremony? { passkeys }
    @ObservationIgnored public private(set) lazy var serviceLogos = ServiceLogos(api: api)
    @ObservationIgnored public let vault: SharedVault
    @ObservationIgnored private let keys: SecureEnclaveKeyStore
    @ObservationIgnored private let keychain: KeychainValueStore
    @ObservationIgnored private let releaseChannel: ReleaseChannel
    @ObservationIgnored private let kind: DeviceKind
    @ObservationIgnored private var store: FileLocalStore? {
        didSet { if store !== oldValue { onDeviceStoreChange?(store) } }
    }
    @ObservationIgnored private let passkeys: PasskeyCeremony?
    @ObservationIgnored private let bundledOrigin: URL?
    @ObservationIgnored private let settings: UserDefaults
    @ObservationIgnored private var triedQuietly = false
    @ObservationIgnored private let heartbeat = HeartbeatSetting()
    @ObservationIgnored private let pushSync: PushTokenSync
    @ObservationIgnored private var configurationRetry: Task<Void, Never>?
    @ObservationIgnored private var showingHandovers: Task<Void, Never>?
    private static let recordAccount = SharedVault.recordAccount

    public static let launched = AppModel()

    public convenience init(bundle: Bundle = .main, kind: DeviceKind = .iphone, passkeys: PasskeyCeremony? = nil, findsMessages: @escaping @Sendable () -> Bool = { false }, turnOnMessages: @escaping @Sendable () async -> Void = {}) {
        Self.logUnknownServerValues(subsystem: bundle.bundleIdentifier ?? "himawari")
        self.init(bundle: bundle, kind: kind, passkeys: passkeys, findsMessages: findsMessages, turnOnMessages: turnOnMessages, restoring: true)
    }

    private static func logUnknownServerValues(subsystem: String) {
        #if canImport(os)
        let logger = Logger(subsystem: subsystem, category: "server-values")
        ServerValueDiagnostics.shared.observe { report in
            logger.notice("unknown \(report.type, privacy: .public) from server: \(report.raw, privacy: .public); shown as its fallback value")
        }
        let streams = Logger(subsystem: subsystem, category: "streams")
        StreamDiagnostics.shared.observe { problem in
            switch problem {
            case let .notOpened(path, connections):
                streams.error("stream \(path, privacy: .public) not opened: server allows \(connections, privacy: .public) connections, needs \(ExecutionStreamPolicy.streamsNeeded, privacy: .public)")
            case let .refused(path, status, code):
                streams.error("stream \(path, privacy: .public) refused: HTTP \(status, privacy: .public) \(code ?? "-", privacy: .public)")
            case let .dropped(path, reason, connectedSeconds):
                streams.notice("stream \(path, privacy: .public) dropped: \(reason.rawValue, privacy: .public) after \(connectedSeconds, format: .fixed(precision: 1), privacy: .public)s connected")
            case let .recovered(path, offlineSeconds):
                streams.notice("stream \(path, privacy: .public) back after \(offlineSeconds, format: .fixed(precision: 1), privacy: .public)s offline")
            }
        }
        #endif
    }

    init(bundle: Bundle = .main, kind: DeviceKind = .iphone, passkeys: PasskeyCeremony? = nil, findsMessages: @escaping @Sendable () -> Bool = { false }, turnOnMessages: @escaping @Sendable () async -> Void = {}, restoring: Bool) {
        self.kind = kind
        self.findsMessages = findsMessages
        self.turnOnMessages = turnOnMessages
        #if DEBUG
        let given: PasskeyCeremony? = passkeys ?? VirtualPasskeys.launched()
        #else
        let given: PasskeyCeremony? = passkeys
        #endif
        #if canImport(AuthenticationServices)
        self.passkeys = given ?? SystemPasskeys()
        #else
        self.passkeys = given
        #endif
        bundledOrigin = ServerOrigin.bundled(bundle)
        settings = UserDefaults.standard
        serverOrigin = settings.string(forKey: Self.serverOverrideKey).flatMap(ServerOrigin.parse) ?? bundledOrigin
        let vault = SharedVault(bundle: bundle)
        self.vault = vault
        keys = vault.keys
        keychain = vault.keychain
        let channel = bundle.object(forInfoDictionaryKey: "HimawariReleaseChannel") as? String
        releaseChannel = channel.flatMap(ReleaseChannel.init(rawValue:)).flatMap { $0 == .unrecognized ? nil : $0 } ?? .direct
        let api = DeviceAPI(http: DeviceHTTPClient())
        self.api = api
        #if DEBUG
        let debugBuild = true
        #else
        let debugBuild = false
        #endif
        pushSync = PushTokenSync(
            transport: api,
            context: PushRegistrationContext(
                environment: PushRegistrationValues.environment(debugBuild: debugBuild),
                topic: bundle.bundleIdentifier ?? "",
                preferredLanguages: { Locale.preferredLanguages }
            )
        )
        #if os(iOS)
        PushBridge.sync = pushSync
        LiveActivityTokens.watch(pushSync)
        let phone = PhoneLiveActions.through(api, confirmKey: keys.signer(.confirm))
        PhoneCallCommandCenter.shared.hangUp = { callId in try? await phone.hangUp(callId) }
        NotificationRouter.shared.transport = api
        NotificationRouter.shared.waitingCountChanged = { [weak self] in
            Task { await self?.actions?.refresh() }
        }
        #endif
        if restoring { restore() }
    }

    private var record: PairingRecord? {
        keychain.read(Self.recordAccount).flatMap { try? JSONDecoder().decode(PairingRecord.self, from: $0) }
    }

    private func save(_ record: PairingRecord?) throws {
        try keychain.write(Self.recordAccount, try record.map { try JSONEncoder().encode($0) })
    }

    private func restore() {
        let presence = [keychain.presence(Self.recordAccount), keys.presence(.device), keys.presence(.confirm)]
        let record = record
        switch RestoreDecision.decide(presence: presence, recordDecodes: record != nil) {
        case .unreadable:
            phase = .signedOut(.keysUnreadable)
            return
        case .forget:
            forget(problem: nil)
            return
        case .use:
            break
        }
        guard let record else { return }
        switch record.status {
        case .active:
            use(record)
            activate()
        case .revoked:
            forget(problem: .removed)
        case .pending, .unrecognized:
            forget(problem: nil)
        }
    }

    private func use(_ record: PairingRecord) {
        api.http.use(DeviceCredentials(origin: record.origin, deviceId: record.deviceId, deviceKey: keys.signer(.device)))
    }

    static let serverOverrideKey = "himawari.serverOrigin"

    static func signedInAtKey(_ origin: URL) -> String { "himawari.signedInAt.\(origin.absoluteString)" }

    public var serverIsDefault: Bool { serverOrigin == bundledOrigin }

    public var signedOutProblem: SignInProblem? {
        if case let .signedOut(problem) = phase { return problem }
        return nil
    }

    public func loadSignInInfo() async {
        guard let origin = serverOrigin else { return }
        if let info = try? await api.signInInfo(origin: origin), origin == serverOrigin {
            learned(info, from: origin)
        }
    }

    private func learned(_ info: SignInInfo, from origin: URL) {
        signInInfo = info
        account = info.account
        let signedInAt = settings.object(forKey: Self.signedInAtKey(origin)) as? Date
        let erased = phase == .active ? nil : info.account?.erased(afterSignInAt: signedInAt)
        accountErased = erased != nil
        guard let erased else { return }
        try? VaultKeychainMasterKeyStore(accessGroup: vault.keychainGroup).removeKeys(createdBefore: erased)
        try? vault.handoverStore().removeAll()
        KeptOnDevice.empty(KeptOnDevice.folders())
        #if os(iOS)
        KeptOnDevice.empty([ListenEvalRecorder.defaultFolder()])
        #endif
        URLCache.shared.removeAllCachedResponses()
        Task { await PhoneWebsites.forget() }
    }

    public func accountClosed(eraseAt: String) {
        account = AccountState(closing: AccountState.Closing(eraseAt: eraseAt, erasing: false), erasedAt: account?.erasedAt)
        forget(problem: nil)
        clearDeliveredNotifications()
    }

    private func clearDeliveredNotifications() {
        #if canImport(UserNotifications)
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        #endif
    }

    public func signInQuietly() async {
        guard !triedQuietly, phase == .signedOut(nil), serverOrigin != nil, signInInfo != nil, account?.closing == nil, !accountErased else { return }
        triedQuietly = true
        await signIn(quietly: true) { flow, origin, device in
            try await flow.signIn(origin: origin, device: device, info: self.signInInfo, immediatelyAvailableOnly: true)
        }
    }

    public func signInWithPasskey() async {
        triedQuietly = true
        await signIn(quietly: false) { flow, origin, device in
            try await flow.signIn(origin: origin, device: device, info: self.signInInfo, immediatelyAvailableOnly: false)
        }
    }

    public func setUp(code: String) async {
        setupProblem = nil
        if signInInfo == nil { await loadSignInInfo() }
        await signIn(quietly: false, setup: true) { flow, origin, device in
            try await flow.setUp(origin: origin, setupCode: code, device: device, info: self.signInInfo)
        }
    }

    public func clearSetupProblem() {
        setupProblem = nil
    }

    public func useServer(_ text: String) async -> Bool {
        guard let origin = ServerOrigin.parse(text), let info = try? await api.signInInfo(origin: origin) else { return false }
        serverOrigin = origin
        learned(info, from: origin)
        if origin == bundledOrigin {
            settings.removeObject(forKey: Self.serverOverrideKey)
        } else {
            settings.set(origin.absoluteString, forKey: Self.serverOverrideKey)
        }
        return true
    }

    public func useDefaultServer() {
        settings.removeObject(forKey: Self.serverOverrideKey)
        serverOrigin = bundledOrigin
        signInInfo = nil
        account = nil
        accountErased = false
        Task { await loadSignInInfo() }
    }

    private func signIn(
        quietly: Bool,
        setup: Bool = false,
        _ attempt: @escaping @MainActor (SignInFlow, URL, SignInDevice) async throws -> PairedDeviceInfo
    ) async {
        guard phase != .signingIn, phase != .active, let origin = serverOrigin, let passkeys else { return }
        let before = phase
        phase = .signingIn
        do {
            try keys.create(.device)
            try keys.create(.confirm)
            let device = SignInDevice(
                kind: kind,
                name: Self.deviceName,
                releaseChannel: releaseChannel,
                devicePublicKey: try keys.signer(.device).publicKeySPKI(),
                confirmPublicKey: try keys.signer(.confirm).publicKeySPKI()
            )
            let signedIn = try await attempt(SignInFlow(api: api, ceremony: passkeys), origin, device)
            guard signedIn.status == .active else { throw DeviceAPIError.invalidResponse }
            let record = PairingRecord(origin: origin, deviceId: signedIn.id, status: .active)
            try save(record)
            settings.set(Date(), forKey: Self.signedInAtKey(origin))
            account = nil
            accountErased = false
            use(record)
            Haptics.shared.report(.pairingSucceeded)
            activate()
        } catch {
            try? keys.delete(.device)
            try? keys.delete(.confirm)
            let problem = SignInProblem.from(error)
            if (error as? DeviceAPIError)?.code == DeviceAPIError.accountErasingCode {
                phase = .signedOut(nil)
                await loadSignInInfo()
            } else if setup {
                setupProblem = problem
                phase = .signedOut(nil)
            } else if quietly || error as? PasskeyCeremonyError == .canceled {
                phase = before
            } else {
                phase = .signedOut(problem)
            }
        }
    }

    @ObservationIgnored var demoHost: String?

    @ObservationIgnored public var onDeviceNotification: (@MainActor (DeviceStreamEvent) -> Void)? {
        didSet { chat?.onNotification = onDeviceNotification }
    }

    @ObservationIgnored public var onDeviceStoreChange: (@MainActor (FileLocalStore?) -> Void)?

    public var deviceStore: FileLocalStore? { store }

    public func ownerPresence(reason: String) -> OwnerPresenceSigner {
        OwnerPresenceSigner(key: keys.signer(.confirm), reason: reason)
    }

    public var serverHost: String? {
        record.map { ServerOrigin.host($0.origin) } ?? demoHost ?? serverOrigin.map(ServerOrigin.host)
    }

    #if DEBUG
    public static func demo(_ phase: AppPhase, host: String? = nil, kind: DeviceKind = .iphone, setupProblem: SignInProblem? = nil, account: AccountState? = nil, accountErased: Bool = false) -> AppModel {
        let model = AppModel(kind: kind, restoring: false)
        model.phase = phase
        model.demoHost = host
        model.setupProblem = setupProblem
        model.account = account
        model.accountErased = accountErased
        if let host {
            model.serverOrigin = ServerOrigin.parse(host)
            model.signInInfo = SignInInfo(rpId: host, setupCode: SetupCodeRule(length: 8, groupSize: 4, alphabet: "ABCDEFGHJKMNPQRSTUVWXYZ23456789"))
        }
        model.configuration = demoConfiguration
        return model
    }

    private static let demoConfiguration = try? JSONDecoder().decode(DeviceConfiguration.self, from: Data("""
    {"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":4,
     "attachments":{"imageCharacters":4000000,"perMessage":4,"messageCharacters":4000000,"fileBytes":209715200,"chunkBytes":786048}}
    """.utf8))

    public func useDemoMain(chat: ChatStore, store: FileLocalStore?) {
        self.chat = chat
        self.store = store
        actions = .demo()
    }

    public func useDemoDeviceStore(_ store: FileLocalStore?) {
        self.store = store
    }

    public func useDemoChat(_ chat: ChatStore, actions: DeviceActionsModel) {
        self.chat = chat
        self.actions = actions
    }

    func useDemoSenses(_ senses: SensesModel, chat: ChatStore) {
        Self.connectRounds(senses, to: chat)
        self.senses = senses
    }
    #endif

    private static func connectRounds(_ senses: SensesModel, to chat: ChatStore) {
        senses.roundOpener = { [weak chat] use in
            guard let chat, let messageId = use.messageId, chat.canReveal(messageId: messageId, in: use.threadId) else { return nil }
            return { chat.reveal(messageId: messageId, in: use.threadId) }
        }
    }

    #if os(iOS)
    var voiceCall: VoiceConversation? {
        guard let call = voiceCalls?.conversation else { return nil }
        return configuration?.voiceCalls == true || call.active ? call : nil
    }
    #endif

    var badgeCount: Int? {
        switch phase {
        case .active: actions?.waiting.count
        case .signingIn: nil
        case .signedOut(let problem): problem == .keysUnreadable || problem == .storageUnavailable ? nil : 0
        }
    }

    public var unsentMessages: Int? {
        guard let local = try? store ?? FileLocalStore.applicationSupport(named: FileLocalStore.deviceName) else { return nil }
        return Outbox.unsentCount(in: local)
    }

    public func startOver() {
        guard emptyStore() else {
            phase = .signedOut(.storageUnavailable)
            return
        }
        forget(problem: nil)
    }

    private func emptyStore() -> Bool {
        showingHandovers?.cancel()
        showingHandovers = nil
        try? vault.handoverOutbox().removeDelivered()
        chat?.stop()
        chat = nil
        serviceLogos.forget()
        Looks.shared.forget()
        timeZones?.stop()
        timeZones = nil
        senses?.suspend()
        senses = nil
        actions = nil
        phoneFolders = nil
        macSources = nil
        #if os(iOS)
        voiceCalls?.close()
        voiceCalls = nil
        #endif
        try? HandoverPhrases(store: vault.handoverStore()).forget()
        do {
            try (store ?? FileLocalStore.applicationSupport(named: FileLocalStore.deviceName)).retire()
            return true
        } catch {
            return false
        }
    }

    private func lookingInApps(api: DeviceAPI, store: FileLocalStore, sharing: PhoneSharingChoice) -> DeviceActionHandler? {
        #if os(iOS)
        return PhoneAppsHere.handler(server: api, store: store, sharing: sharing) { [weak self] in self?.voiceCalls?.conversation.active ?? false }
        #else
        return nil
        #endif
    }

    public func retryReadingKeys() {
        restore()
    }

    private func activate() {
        guard let record else {
            phase = .signedOut(.keysUnreadable)
            return
        }
        do {
            let store = try FileLocalStore.applicationSupport(named: FileLocalStore.deviceName)
            try store.claim(for: record.deviceId)
            self.store = store
            let signedInAt = Self.signedInAtKey(record.origin)
            if settings.object(forKey: signedInAt) == nil { settings.set(Date.distantPast, forKey: signedInAt) }
            let heartbeat = heartbeat
            let switches = SenseSwitches(store: store)
            let sharing = PhoneSharingChoice(store: store)
            let looksInApps = lookingInApps(api: api, store: store, sharing: sharing)
            let executor = DeviceActionExecutor(
                transport: api,
                journal: DeviceActionJournal(store: store),
                handlers: AppleDeviceActions.handlers(
                    isOn: { switches.isOn($0) },
                    turnOn: { [weak self] item in await self?.senses?.turnOn(item) },
                    findsMessages: findsMessages,
                    turnOnMessages: turnOnMessages,
                    files: api,
                    lookingInApps: looksInApps
                ),
                now: { [http = api.http] in http.correctedNow }
            )
            let actions = DeviceActionsModel(api: api, executor: executor, confirm: keys.signer(.confirm), store: store)
            self.actions = actions
            actions.sharing = looksInApps.map { _ in sharing }
            actions.access.folders = DeviceFiles.shared.map(FolderKeeper.init)
            actions.access.foldersChanged = { [weak self] in self?.onFoldersChanged?() }
            #if os(iOS)
            phoneFolders = DeviceFiles.shared.map { PhoneFoldersStore(keeper: FolderKeeper(files: $0)) }
            #else
            macSources = MacSourcesReporter(transport: api)
            #endif
            Looks.shared.connect(api)
            Task { await Looks.shared.refresh() }
            let chat = ChatStore(
                api: api,
                store: store,
                heartbeatSeconds: { heartbeat.seconds },
                onSessionInvalid: { [weak self] in self?.checkRevoked() },
                onDeviceActions: { [weak actions] in actions?.deviceActionsChanged() },
                onLooks: { Task { await Looks.shared.refresh() } },
                images: Self.imageFitter
            )
            chat.onNotification = onDeviceNotification
            chat.heldActions = GatewayHeldActions(http: api.http, confirmKey: keys.signer(.confirm))
            let reports = AppReporter(api: api, confirmKey: keys.signer(.confirm), store: store, onScreen: onScreen)
            chat.onConnectionChange = { [weak reports] online, offlineShown in
                reports?.connectionChanged(online: online, offlineShown: offlineShown)
            }
            self.reports = reports
            startDiagnostics()
            let timeZones = DeviceTimeZoneReporter(api: api, inForeground: { [weak self] in self?.foreground ?? false }, screen: { BrowserLivePlace.current })
            chat.onRunEnded = { [weak actions] in Task { await actions?.refresh() } }
            chat.onOwnerSent = { [weak timeZones] in timeZones?.ownerUsedNow() }
            timeZones.start()
            self.timeZones = timeZones
            self.chat = chat
            #if os(iOS)
            voiceCalls = VoiceCallHost(
                api: api,
                chat: chat,
                mainThread: { MainThreadLookup.remembered(in: store) },
                allowed: { [weak self] in self?.configuration?.voiceCalls != false }
            )
            #endif
            let service = LiveSensesService(
                api: api,
                store: store,
                deviceId: record.deviceId,
                confirmation: EnclaveConfirmation(keys: keys),
                operations: Self.phoneOperations([SenseOperation.deleteRecords]),
                configuration: { [weak self] in self?.configuration },
                refreshConfiguration: { [weak self] in await self?.refreshConfiguration() }
            )
            let senses = SensesModel(service: service, store: store)
            senses.authorizationChanged = { [weak actions] in actions?.deviceActionsChanged() }
            Self.connectRounds(senses, to: chat)
            self.senses = senses
            phase = .active
            if foreground { timeZones.ownerUsedNow() }
            chat.start()
            actions.deviceActionsChanged()
            Task {
                await refreshConfiguration()
                await senses.refresh()
            }
            deliverWaitingHandovers()
            registerForPush()
        } catch {
            phase = .signedOut(.storageUnavailable)
        }
    }

    public func refreshConfiguration() async {
        configurationRetry?.cancel()
        configurationRetry = nil
        do {
            let configuration = try await api.configuration()
            self.configuration = configuration
            rememberHandoverLimits(configuration)
            heartbeat.seconds = TimeInterval(configuration.heartbeatSeconds)
            chat?.limitStreams(to: configuration.streamConnections)
        } catch let error as DeviceAPIError where error.isRevoked {
            signedOutByServer(error)
        } catch {
            retryConfiguration(failures: 1)
        }
    }

    private func retryConfiguration(failures: Int) {
        configurationRetry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(DeviceEventStream.backoff(failures: failures)))
            guard !Task.isCancelled, let self, phase == .active else { return }
            do {
                let configuration = try await api.configuration()
                self.configuration = configuration
                rememberHandoverLimits(configuration)
                heartbeat.seconds = TimeInterval(configuration.heartbeatSeconds)
                chat?.limitStreams(to: configuration.streamConnections)
                configurationRetry = nil
            } catch let error as DeviceAPIError where error.isRevoked {
                signedOutByServer(error)
            } catch {
                retryConfiguration(failures: failures + 1)
            }
        }
    }

    private func deliverWaitingHandovers() {
        guard let store = try? vault.handoverStore() else { return }
        HandoverLanguage.remember(in: store)
        #if canImport(UIKit)
        showWaitingHandovers()
        HandoverDelivery.resume()
        #endif
    }

    #if canImport(UIKit)
    private func showWaitingHandovers() {
        showingHandovers?.cancel()
        guard let chat, let store, let outbox = try? vault.handoverOutbox() else { return }
        chat.onSendHandedOver = { HandoverDelivery.resume() }
        chat.onHandedOverListed = { ids in
            Task.detached(priority: .utility) { for id in ids { outbox.remove(shareId: id) } }
        }
        showingHandovers = Task { [weak chat] in
            for await _ in outbox.changes() {
                let shares = await Task.detached(priority: .userInitiated) { outbox.waiting() }.value
                guard !Task.isCancelled, let chat else { return }
                guard let threadId = MainThreadLookup.remembered(in: store) else { continue }
                await chat.showHandedOver(shares, in: threadId) { outbox.pictures(of: $0) }
            }
        }
    }
    #endif

    private func rememberHandoverLimits(_ configuration: DeviceConfiguration) {
        guard let limits = configuration.attachments, let store = try? vault.handoverStore() else { return }
        HandoverLimits(store: store).remember(limits)
    }

    private func signedOutByServer(_ error: DeviceAPIError) {
        forget(problem: error.isAccountClosed ? nil : .removed)
        if error.isAccountClosed { clearDeliveredNotifications() }
    }

    private func checkRevoked() {
        Task { await refreshConfiguration() }
    }

    public func movedToBackground() {
        foreground = false
        onScreen = false
        reports?.movedToBackground()
        #if os(iOS)
        reports?.scrolled(ScrollHitchMeter.shared.drain())
        #endif
    }

    private func startDiagnostics() {
        #if canImport(MetricKit) && (os(iOS) || os(macOS))
        guard diagnostics == nil else { return }
        let subscriber = AppDiagnosticsSubscriber(
            deliver: { [weak self] findings in self?.reports?.diagnosed(findings) },
            scrolled: { [weak self] entries in self?.reports?.measuredScrolling(entries) }
        )
        diagnostics = subscriber
        subscriber.start()
        #endif
    }

    public func windowSeen(_ seen: Bool) {
        onScreen = seen
        if seen, let chat, chat.connection != .online { chat.reconnect() }
        reports?.screenChanged(onScreen: seen)
    }

    public func becameActive() {
        foreground = true
        #if os(iOS)
        onScreen = true
        #endif
        if phase == .signedOut(.keysUnreadable) || phase == .signedOut(.storageUnavailable) {
            restore()
            return
        }
        guard phase == .active else {
            if account?.closing != nil { Task { await loadSignInInfo() } }
            return
        }
        timeZones?.ownerUsedNow()
        chat?.reconnect()
        reports?.screenChanged(onScreen: onScreen)
        actions?.deviceActionsChanged()
        deliverWaitingHandovers()
        removeSettledNotifications()
        registerForPush()
        Task {
            await refreshConfiguration()
            await senses?.refresh()
        }
    }

    private func registerForPush() {
        #if os(iOS)
        let sync = pushSync
        Task {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            UIApplication.shared.registerForRemoteNotifications()
            await sync.deviceReady()
        }
        #endif
    }

    private func removeSettledNotifications() {
        #if canImport(UserNotifications)
        let settler = NotificationSettler(center: SystemDeliveredNotifications(), source: api)
        Task { await settler.reconcile() }
        #endif
    }

    public func removedThisDevice() {
        forget(problem: nil)
    }

    private func forget(problem: SignInProblem?) {
        configurationRetry?.cancel()
        configurationRetry = nil
        _ = emptyStore()
        configuration = nil
        store = nil
        try? keys.delete(.device)
        try? keys.delete(.confirm)
        try? save(nil)
        api.http.use(nil)
        Task { [pushSync] in await pushSync.deviceGone() }
        phase = .signedOut(problem)
    }

    static var deviceName: String {
        #if canImport(UIKit)
        PairingRequestLimits.deviceName(UIDevice.current.name)
        #else
        PairingRequestLimits.deviceName(Host.current().localizedName ?? "", fallback: "Mac")
        #endif
    }
}

struct EnclaveConfirmation: ConfirmationSigner {
    let keys: SecureEnclaveKeyStore

    func confirmKey() -> DeviceKeySigner {
        keys.signer(.confirm)
    }
}

final class HeartbeatSetting: @unchecked Sendable {
    private let lock = NSLock()
    private var value: TimeInterval = .infinity

    var seconds: TimeInterval {
        get { lock.withLock { value } }
        set { lock.withLock { value = newValue } }
    }
}

extension AppModel {
    static func phoneOperations(_ types: [String]) -> Set<String> {
        Set(types.filter { type in
            guard let capability = ClientCapabilities.find(.v2, type) else { return false }
            return capability.tier != .notOnPhone
        })
    }
}

#if DEBUG
extension AccountState {
    static func demoClosing(erasing: Bool) -> AccountState {
        let days = Date(timeIntervalSinceNow: 7 * 24 * 60 * 60)
        return AccountState(closing: Closing(eraseAt: days.formatted(.iso8601), erasing: erasing), erasedAt: nil)
    }

    static func demoErased() -> AccountState {
        let gone = Date(timeIntervalSinceNow: 30 * 24 * 60 * 60)
        return AccountState(closing: nil, erasedAt: Date().formatted(.iso8601), lockedBackupsGoneAt: gone.formatted(.iso8601))
    }
}
#endif
