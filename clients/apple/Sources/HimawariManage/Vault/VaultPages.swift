#if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
import HimawariCore
import HimawariDesign
import PhotosUI
import SwiftUI

typealias VL = ManageLayout.VaultSheet

@MainActor
enum VaultAssembly {
    static func model(api: DeviceAPI, confirmKey: DeviceKeySigner) -> VaultModel {
        let deviceId = api.http.currentCredentials?.deviceId ?? ""
        let session = VaultSession(
            transport: DeviceVaultTransport(api: api, confirmKey: confirmKey),
            keys: VaultKeychainMasterKeyStore(accessGroup: SharedVault(bundle: .main).keychainGroup),
            floor: DefaultsVaultManifestFloor(deviceId: deviceId),
            deviceId: deviceId
        )
        return VaultModel(session: session)
    }

    static func payments(api: DeviceAPI, confirmKey: DeviceKeySigner) -> DoneActionsStore {
        DoneActionsStore(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)), only: .payments)
    }

    static func host(_ origin: String) -> String {
        origin.hasPrefix("https://") ? String(origin.dropFirst("https://".count)) : origin
    }

    static func declined(_ error: Error) -> Bool {
        !(error is VaultSessionError || error is DeviceAPIError || error is VaultMasterKeyError || error is VaultCryptoError || error is DecodingError || error is URLError || error is HTTPExchangeError)
    }

    static func message(_ error: Error) -> String? {
        switch error {
        case VaultSessionError.conflict: M.vaultConflict
        case VaultSessionError.requestGone: M.vaultRequestGone
        case VaultSessionError.requestMismatch: M.vaultRequestMismatch
        case VaultSessionError.manifestInvalid, VaultSessionError.manifestRolledBack: M.vaultManifestInvalid
        case VaultSessionError.keyMissing: M.vaultKeyMissing
        case _ where declined(error): nil
        default: M.vaultSaveFailed
        }
    }
}

public struct VaultRootView: View {
    @State private var model: VaultModel
    @State private var sites: BrowserSitesModel
    @State private var settings: SettingsStore
    @State private var payments: DoneActionsStore
    @State private var path: [VaultRoute] = []
    private let close: () -> Void

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner, close: @escaping () -> Void) {
        _model = State(initialValue: VaultAssembly.model(api: api, confirmKey: confirmKey))
        _sites = State(initialValue: BrowserSitesModel(api: api))
        _settings = State(initialValue: SettingsStore(directory: SignedDeviceDirectory(http: api.http, confirmKey: confirmKey)))
        _payments = State(initialValue: VaultAssembly.payments(api: api, confirmKey: confirmKey))
        self.close = close
    }

    public var body: some View {
        NavigationStack(path: $path) {
            VaultRouteView(route: .list, model: model, sites: sites, settings: settings, payments: payments, nav: nav(.list), close: close)
                .navigationDestination(for: VaultRoute.self) { route in
                    VaultRouteView(route: route, model: model, sites: sites, settings: settings, payments: payments, nav: nav(route), close: nil)
                }
        }
        .task { await model.load() }
        .task { await sites.load() }
        .task { await payments.load() }
    }

    private func nav(_ route: VaultRoute) -> VaultNav {
        VaultNav(
            push: { path.append($0) },
            pop: { path.leave(route) },
            backToList: { if path.last == route { path = [] } })
    }
}

struct VaultRouteView: View {
    let route: VaultRoute
    let model: VaultModel
    let sites: BrowserSitesModel
    let settings: SettingsStore
    let payments: DoneActionsStore
    let nav: VaultNav
    let close: (() -> Void)?

    var body: some View {
        switch route {
        case .list:
            VaultListPage(model: model, sites: sites, open: { nav.push(.item($0)) }, add: { nav.push(.add) }, security: { nav.push(.security) }, payments: payments, close: close)
        case .add:
            VaultAddPage(manual: { nav.push(.manual) }, back: nav.pop)
        case .manual:
            VaultFormPage(model: model, done: nav.backToList, back: nav.pop)
        case .item(let id):
            VaultItemPage(model: model, itemId: id, replace: { nav.push(.replace(id, $0)) }, deleted: nav.backToList, back: nav.pop)
        case .replace(let id, let field):
            VaultReplacePage(model: model, itemId: id, field: field, back: nav.pop)
        case .security:
            VaultSecurityPage(model: model, settings: settings, back: nav.pop)
        }
    }
}

struct VaultListPage: View {
    let model: VaultModel
    let sites: BrowserSitesModel
    let open: (String) -> Void
    let add: () -> Void
    let security: () -> Void
    let payments: DoneActionsStore
    let close: (() -> Void)?

    var body: some View {
        SettingsPage(title: M.vaultTitle, close: close) {
            switch model.phase {
            case .loading:
                ProgressView().frame(maxWidth: .infinity)
            case .keyMissing:
                VaultNote(M.vaultKeyMissing)
            case .manifestInvalid:
                VaultNote(M.vaultManifestInvalid, tone: .danger)
            case .failed:
                EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
            case .ready:
                Section {
                    ForEach(model.items, id: \.id) { item in
                        Button { open(item.id) } label: {
                            SettingsRow(
                                icon: item.kind == .apiKey ? .key : .lock,
                                title: item.name,
                                detail: M.vaultUsedLine(item.origins.map(VaultAssembly.host).joined(separator: " · "), lastUse(item.id)),
                                chevron: true)
                        }
                    }
                    Button(action: add) {
                        Label {
                            Text(M.vaultAdd)
                        } icon: {
                            RowIcon(.plus)
                        }
                    }
                } footer: {
                    Text(M.vaultIntro).foregroundStyle(Color.hmMuted)
                }
            }
            PaymentsSection(store: payments)
            BrowserSitesSection(model: sites)
            if model.phase != .loading && model.phase != .failed {
                SettingsGroup(label: nil) {
                    Button(action: security) {
                        SettingsRow(icon: .shieldLock, title: M.vaultSecurityTitle, detail: M.vaultSecuritySubtitle, chevron: true)
                    }
                }
            }
        }
        .refreshable {
            await model.load()
            await sites.load()
            await payments.load()
        }
    }

    private func lastUse(_ itemId: String) -> String? {
        model.lastUse[itemId].flatMap(Timestamp.parse).map { M.dayAndTime($0, now: Date(), calendar: .current) }
    }
}

struct VaultNote: View {
    enum Tone {
        case muted
        case danger
    }

    let text: String
    let tone: Tone

    init(_ text: String, tone: Tone = .muted) {
        self.text = text
        self.tone = tone
    }

    var body: some View {
        Text(text)
            .hmType(VL.note)
            .foregroundStyle(tone == .danger ? Color.hmDanger : Color.hmMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, SL.groupLabelPadding)
            .outsideRowCard()
    }
}

struct VaultAddPage: View {
    let manual: () -> Void
    let back: () -> Void

    var body: some View {
        SettingsPage(title: M.vaultAdd) {
            SettingsGroup(label: nil) {
                Button(action: manual) {
                    SettingsRow(icon: .pencil, title: M.vaultManual, detail: M.vaultManualSubtitle, chevron: true)
                }
            }
            VaultNote(M.vaultAddLater)
            VaultNote(M.vaultEncryptedHere)
        }
    }
}

struct VaultFieldRow<Field: View>: View {
    let label: String
    var note: String? = nil
    var noteIsWarning = false
    @ViewBuilder let field: Field

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(label).hmType(DesignTokens.TypeScale.caption).foregroundStyle(Color.hmMuted)
            field
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
            if let note {
                Text(note).hmType(DesignTokens.TypeScale.caption).foregroundStyle(noteIsWarning ? Color.hmDanger : Color.hmMuted)
            }
        }
        .padding(.vertical, SL.rowPaddingVertical)
        .frame(minHeight: VL.fieldMinHeight, alignment: .leading)
    }
}

struct VaultSecretField: View {
    let label: String
    @Binding var value: String
    var scannable = false
    @State private var scanning = false
    @State private var choosingPhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var photoNote: String?

    var body: some View {
        VaultFieldRow(label: label, note: photoNote, noteIsWarning: photoNote != nil) {
            HStack(spacing: VL.buttonGap) {
                SecureField("", text: $value)
                    #if os(iOS)
                    .textContentType(.oneTimeCode)
                    #endif
                if scannable {
                    Menu {
                        if QRCodeScannerAvailability.available {
                            Button { scanning = true } label: { Label(M.vaultScan, systemImage: "qrcode.viewfinder") }
                        }
                        Button { choosingPhoto = true } label: { Label(M.vaultScanPhoto, systemImage: "photo") }
                    } label: {
                        RowIcon(.scan)
                            .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                            .contentShape(Rectangle())
                    }
                    .menuIndicator(.hidden)
                    .accessibilityLabel(Text(M.vaultScanMenu))
                }
            }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task { await read(item) }
        }
        #if canImport(VisionKit) && os(iOS)
        .fullScreenCover(isPresented: $scanning) {
            ZStack(alignment: .topLeading) {
                QRCodeScanner(accepts: { VaultOTPAuth.seed(from: $0) != nil }, found: { scanned in
                    value = VaultOTPAuth.seed(from: scanned) ?? ""
                    photoNote = nil
                    scanning = false
                })
                .ignoresSafeArea()
                ScannerFrame(caption: Text(M.vaultScanAim))
                ScannerCloseButton(Text(M.close)) { scanning = false }
                    .padding(.leading, DesignTokens.Size.pagePaddingX)
                    .frame(height: DesignTokens.Size.navBarHeight)
            }
        }
        #endif
    }

    private func read(_ item: PhotosPickerItem) async {
        defer { photo = nil }
        guard let data = try? await item.loadTransferable(type: Data.self) else {
            photoNote = M.vaultScanPhotoNone
            return
        }
        let found = await QRCodeImageReader.payloads(in: data).lazy.compactMap(VaultOTPAuth.seed(from:)).first
        if let found {
            value = found
            photoNote = nil
        } else {
            photoNote = M.vaultScanPhotoNone
        }
    }
}

enum QRCodeScannerAvailability {
    @MainActor static var available: Bool {
        #if canImport(VisionKit) && os(iOS)
        QRCodeScanner.available
        #else
        false
        #endif
    }
}

struct VaultFormPrefill: Equatable, Sendable {
    var name = ""
    var site = ""
    var username = ""
    var totp = ""
    var note: String?

    init(name: String = "", site: String = "", username: String = "", totp: String = "", note: String? = nil) {
        self.name = name
        self.site = site
        self.username = username
        self.totp = totp
        self.note = note
    }

    init?(otpauth link: String) {
        guard let parsed = VaultOTPAuth.parse(link) else { return nil }
        let issuer = parsed.issuer ?? ""
        self.init(
            name: String(issuer.prefix(VaultContract.nameCharacters)),
            site: "",
            username: parsed.account ?? "",
            totp: parsed.parameters.stored,
            note: M.vaultOTPAuthLinkNote
        )
    }
}

struct VaultFormPage: View {
    let model: VaultModel
    let done: () -> Void
    let back: () -> Void
    @State private var kind: VaultItemKind = .login
    @State private var name: String
    @State private var site: String
    @State private var username: String
    @State private var secret = ""
    @State private var totp: String
    private let note: String?

    init(model: VaultModel, prefill: VaultFormPrefill = VaultFormPrefill(), done: @escaping () -> Void, back: @escaping () -> Void) {
        self.model = model
        self.done = done
        self.back = back
        _name = State(initialValue: prefill.name)
        _site = State(initialValue: prefill.site)
        _username = State(initialValue: prefill.username)
        _totp = State(initialValue: prefill.totp)
        note = prefill.note
    }
    @State private var busy = false
    @State private var failure: String?

    private var origin: String? { VaultContract.origin(site.trimmingCharacters(in: .whitespacesAndNewlines)) }
    private var totpValid: Bool { totp.isEmpty || VaultTOTP.normalized(totp) != nil }
    private var valid: Bool { VaultContract.name(name) != nil && origin != nil && !secret.isEmpty && totpValid }

    var body: some View {
        SettingsPage(title: M.vaultManual) {
            if let note { VaultNote(note) }
            Picker("", selection: $kind) {
                Text(M.vaultKindLogin).tag(VaultItemKind.login)
                Text(M.vaultKindKey).tag(VaultItemKind.apiKey)
            }
            .outsideRowCard()
            .pickerStyle(.segmented)
            .labelsHidden()
            SettingsGroup(label: nil) {
                VaultFieldRow(label: M.vaultName) { TextField("", text: $name) }
                VaultFieldRow(label: M.vaultSite, note: siteNote, noteIsWarning: origin == nil && !site.isEmpty) {
                    TextField(M.vaultSitePlaceholder, text: $site)
                        #if os(iOS)
                        .keyboardType(.URL)
                        #endif
                }
                if kind == .login {
                    VaultFieldRow(label: M.vaultUsername) {
                        TextField("", text: $username)
                            #if os(iOS)
                            .textContentType(.username)
                            #endif
                    }
                    VaultSecretField(label: M.vaultPassword, value: $secret)
                    VaultSecretField(label: M.vaultTOTP, value: $totp, scannable: true)
                } else {
                    VaultSecretField(label: M.vaultKey, value: $secret)
                }
            }
            if !totpValid { VaultNote(M.vaultTOTPInvalid, tone: .danger) }
            if let failure { VaultNote(failure, tone: .danger) }
            Button(action: save) { Text(M.vaultSave) }
                .prominentButton()
                .controlSize(.large)
                .buttonSizing(.flexible)
                .disabled(!valid || busy)
                .outsideRowCard()
        }
    }

    private var siteNote: String? {
        if let origin { return M.vaultSiteSaved(origin) }
        return site.isEmpty ? nil : M.vaultSiteInvalid
    }

    private func save() {
        guard let origin else { return }
        var values: [String: String] = [:]
        if kind == .login {
            values["password"] = secret
            if !username.isEmpty { values["username"] = username }
            if !totp.isEmpty, let stored = VaultTOTP.normalized(totp) { values["totp"] = stored }
        } else {
            values["api_key"] = secret
        }
        let item = VaultItemValues(name: name, kind: kind, origins: [origin], values: values, backgroundAllowed: false)
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await model.add(item)
                secret = ""
                totp = ""
                done()
            } catch {
                failure = VaultAssembly.message(error)
            }
        }
    }
}

struct VaultItemPage: View {
    let model: VaultModel
    let itemId: String
    let replace: (VaultItemField) -> Void
    let deleted: () -> Void
    let back: () -> Void
    @State private var confirmingDelete = false
    @State private var deleting = false
    @State private var failure: String?

    var body: some View {
        SettingsPage(title: model.item(itemId)?.name ?? M.vaultTitle) {
            if let item = model.item(itemId) {
                SettingsGroup(label: nil) {
                    SettingsRow(icon: nil, title: M.vaultSiteRow, detail: item.origins.joined(separator: "\n"))
                    if let username = model.usernames[item.id] {
                        SettingsRow(icon: nil, title: M.vaultUsername, detail: username)
                    }
                    hiddenRow(item.kind == .apiKey ? M.vaultKey : M.vaultPassword, field: .secret)
                    if item.fields.contains("totp") {
                        hiddenRow(M.vaultTOTPShort, field: .totp)
                    }
                }
                SettingsGroup(label: M.vaultUsageTitle) {
                    let entries = model.usage[item.id] ?? []
                    if entries.isEmpty {
                        SettingsRow(icon: nil, title: M.vaultUsageEmpty)
                    } else {
                        ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                            SettingsRow(icon: nil, title: entry.purpose ?? VaultAssembly.host(entry.origin), detail: usageLine(entry))
                        }
                    }
                }
                if let failure { VaultNote(failure, tone: .danger) }
                DestructiveRow(title: M.vaultDelete) { confirmingDelete = true }
                .disabled(deleting)
                .confirmationDialog(M.vaultDelete, isPresented: $confirmingDelete, titleVisibility: .visible) {
                    Button(M.vaultDelete, role: .destructive) { delete() }
                }
            } else {
                EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
            }
        }
        .task { await model.loadUsage(itemId) }
    }

    private func hiddenRow(_ title: String, field: VaultItemField) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: SL.rowGap) {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    Text(title).hmType(SL.rowValue).foregroundStyle(Color.hmText)
                    Text(M.vaultStoredHidden).hmType(DesignTokens.TypeScale.caption).foregroundStyle(Color.hmMuted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button { replace(field) } label: {
                    Text(M.vaultReplace).hmType(DesignTokens.TypeScale.rowAction).foregroundStyle(Color.hmText)
                }
                .buttonStyle(.pressable)
            }
            .padding(.vertical, SL.rowPaddingVertical)
        }
    }

    private func usageLine(_ entry: VaultUsageEntry) -> String {
        let when = Timestamp.parse(entry.at).map { M.dayAndTime($0, now: Date(), calendar: .current) } ?? ""
        return "\(when) · \(M.vaultUsageOutcome(entry.outcome))"
    }

    private func delete() {
        failure = nil
        deleting = true
        Task {
            defer { deleting = false }
            do {
                try await model.delete(itemId)
                deleted()
            } catch {
                failure = VaultAssembly.message(error)
            }
        }
    }
}

struct VaultReplacePage: View {
    let model: VaultModel
    let itemId: String
    let field: VaultItemField
    let back: () -> Void
    @State private var value = ""
    @State private var busy = false
    @State private var failure: String?

    private var label: String {
        switch field {
        case .secret: model.item(itemId)?.kind == .apiKey ? M.vaultKey : M.vaultPassword
        case .username: M.vaultUsername
        case .totp: M.vaultTOTPShort
        }
    }

    private var valid: Bool {
        guard !value.isEmpty else { return false }
        return field != .totp || VaultTOTP.normalized(value) != nil
    }

    var body: some View {
        SettingsPage(title: M.vaultReplace) {
            SettingsGroup(label: nil) {
                VaultSecretField(label: label, value: $value, scannable: field == .totp)
            }
            if let failure { VaultNote(failure, tone: .danger) }
            Button(action: save) { Text(M.vaultReplaceWith) }
                .prominentButton()
                .controlSize(.large)
                .buttonSizing(.flexible)
                .disabled(!valid || busy)
                .outsideRowCard()
        }
    }

    private func save() {
        busy = true
        failure = nil
        let replacement = field == .totp ? (VaultTOTP.normalized(value) ?? value) : value
        Task {
            defer { busy = false }
            do {
                try await model.replace(itemId, field: field, with: replacement)
                value = ""
                back()
            } catch {
                failure = VaultAssembly.message(error)
            }
        }
    }
}

struct VaultSecurityPage: View {
    let model: VaultModel
    let settings: SettingsStore
    let back: () -> Void
    @State private var revoking: PairedDevice?
    @State private var confirmingRotate = false
    @State private var busy = false
    @State private var note: String?

    private var phones: [PairedDevice] { settings.devices.filter { $0.kind == "iphone" } }

    var body: some View {
        SettingsPage(title: M.vaultSecurityTitle) {
            SettingsGroup(label: M.vaultPhonesGroup) {
                ForEach(phones) { device in
                    HStack(spacing: SL.rowGap) {
                        SettingsRow(
                            icon: .deviceMobile,
                            title: device.name,
                            detail: settings.isThisDevice(device) ? M.vaultThisPhone : M.presence(settings.presence(device)))
                        if !settings.isThisDevice(device) {
                            Button(role: .destructive) { revoking = device } label: {
                                Text(M.vaultRevoke).hmType(DesignTokens.TypeScale.rowAction).foregroundStyle(Color.hmDanger)
                            }
                            .buttonStyle(.pressable)
                        }
                    }
                }
            }
            VaultNote(M.vaultRevokeNote)
            SettingsGroup(label: nil) {
                Button { confirmingRotate = true } label: {
                    SettingsRow(icon: .refresh, title: M.vaultRotate, detail: M.vaultRotateSubtitle, chevron: true)
                }
                .disabled(busy || model.phase != .ready)
            }
            if let note { VaultNote(note, tone: note == M.vaultRotateDone ? .muted : .danger) }
            VaultNote(M.vaultKeyLocation)
        }
        .task { await settings.load() }
        .confirmationDialog(M.vaultRotate, isPresented: $confirmingRotate, titleVisibility: .visible) {
            Button(M.vaultRotate, role: .destructive) { rotate() }
        } message: {
            Text(M.vaultRotateSubtitle)
        }
        .confirmationDialog(M.vaultRevoke, isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }), titleVisibility: .visible) {
            if let device = revoking {
                Button(M.vaultRevokeReason(device.name), role: .destructive) { revoke(device) }
            }
        }
    }

    private func rotate() {
        busy = true
        note = nil
        Task {
            defer { busy = false }
            do {
                try await model.rotate()
                note = M.vaultRotateDone
            } catch {
                note = VaultAssembly.message(error)
            }
        }
    }

    private func revoke(_ device: PairedDevice) {
        revoking = nil
        Task {
            do {
                try await settings.revoke(device, reason: M.vaultRevokeReason(device.name))
            } catch {
                note = M.vaultSaveFailed
            }
        }
    }
}

public struct VaultApprovalView: View {
    @State private var model: VaultModel
    private let requestId: String
    private let close: () -> Void
    @State private var busy = false
    @State private var failure: String?

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner, requestId: String, close: @escaping () -> Void) {
        _model = State(initialValue: VaultAssembly.model(api: api, confirmKey: confirmKey))
        self.requestId = requestId
        self.close = close
    }

    public var body: some View {
        SettingsPage(systemBar: false) {
            SheetHeader(title: M.vaultApproveTitle, action: close)
            switch model.phase {
            case .loading:
                ProgressView().frame(maxWidth: .infinity)
            case .keyMissing:
                VaultNote(M.vaultKeyMissing)
            case .manifestInvalid:
                VaultNote(M.vaultManifestInvalid, tone: .danger)
            case .failed:
                EmptyStateView(Text(M.loadFailed)).frame(minHeight: DesignTokens.Size.emptyMinHeight)
            case .ready:
                if let request = model.request(requestId) {
                    approval(request)
                } else {
                    VaultNote(M.vaultRequestGone)
                }
            }
            if let failure { VaultNote(failure, tone: .danger) }
        }
        .task { await model.load() }
    }

    @ViewBuilder
    private func approval(_ request: VaultPendingRequest) -> some View {
        let items = request.itemIds.compactMap(model.item)
        VStack(alignment: .leading, spacing: VL.formGap) {
            ForEach(items, id: \.id) { item in
                HStack(spacing: VL.buttonGap) {
                    RowIcon(item.kind == .apiKey ? .key : .lock)
                        .frame(width: VL.tile, height: VL.tile)
                        .background(Color.hmFill, in: RoundedRectangle(cornerRadius: VL.tileRadius))
                    VStack(alignment: .leading, spacing: SL.rowTextGap) {
                        Text(item.name).hmType(VL.itemTitle).foregroundStyle(Color.hmText)
                        Text(M.vaultOnlyFor(request.origin)).hmType(DesignTokens.TypeScale.caption).foregroundStyle(Color.hmMuted)
                    }
                }
            }
            HStack(spacing: SL.rowTextGap) {
                Icon(.check, size: DesignTokens.IconSize.chevron).foregroundStyle(Color.hmText)
                Text(M.vaultMatches).hmType(DesignTokens.TypeScale.caption).foregroundStyle(Color.hmMuted)
            }
            Divider()
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(M.vaultPurposeLabel).hmType(DesignTokens.TypeScale.caption).foregroundStyle(Color.hmMuted)
                Text(request.purpose).hmType(SL.rowValue).foregroundStyle(Color.hmText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        VaultNote(M.vaultApproveFooter)
        HStack(spacing: VL.buttonGap) {
            Button { deny(request) } label: { Text(M.vaultDeny) }
                .buttonStyle(.glass)
                .controlSize(.large)
                .buttonSizing(.flexible)
            Button { approve(items.map(\.name)) } label: {
                HStack(spacing: VL.buttonGap) {
                    RowIcon(.faceId)
                    Text(M.vaultApprove)
                }
            }
            .prominentButton()
            .controlSize(.large)
            .buttonSizing(.flexible)
        }
        .disabled(busy)
        .outsideRowCard()
    }

    private func approve(_ names: [String]) {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await model.approve(requestId, reason: M.vaultApproveReason(names.joined(separator: "、")))
                close()
            } catch {
                failure = VaultAssembly.message(error)
            }
        }
    }

    private func deny(_ request: VaultPendingRequest) {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await model.deny(request)
                close()
            } catch {
                failure = VaultAssembly.message(error)
            }
        }
    }
}
#endif
