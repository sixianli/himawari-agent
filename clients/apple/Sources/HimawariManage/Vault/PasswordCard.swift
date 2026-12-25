#if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
import HimawariCore
import HimawariDesign
import SwiftUI

public enum PasswordUse: Equatable, Sendable {
    case page(host: String, fields: [BrowserSignInField])
    case vault
    case vaultByHand

    fileprivate var asksForSite: Bool {
        if case .page = self { false } else { true }
    }

    fileprivate func asks(for field: BrowserSignInField) -> Bool {
        if case let .page(_, fields) = self { fields.contains(field) } else { true }
    }

    fileprivate var title: String {
        if case let .page(host, _) = self { M.passwordCardPageTitle(host) } else { M.vaultKeepTitle }
    }

    fileprivate var note: String {
        if case .page = self { M.passwordCardPageNote } else { M.vaultKeepNote }
    }

    fileprivate var action: String {
        if case .page = self { M.passwordCardFill } else { M.vaultSave }
    }
}

public struct PasswordEntry: Sendable {
    public var origin: String?
    public var username: String
    public var password: String
    public var code: String
    public var keeps: Bool

    var vaultItem: VaultItemValues? {
        guard let origin, !password.isEmpty else { return nil }
        var values = ["password": password]
        if !username.isEmpty { values["username"] = username }
        if let stored = VaultTOTP.normalized(code) { values["totp"] = stored }
        let name = String(origin.dropFirst("https://".count).prefix(VaultContract.nameCharacters))
        return VaultItemValues(name: name, kind: .login, origins: [origin], values: values, backgroundAllowed: false)
    }
}

public enum PasswordRefusal: Sendable, Equatable {
    case cancelled
    case failed(String)
    case pageUnfillable(String)

    fileprivate var words: String? {
        switch self {
        case .cancelled: nil
        case let .failed(words), let .pageUnfillable(words): words
        }
    }
}

public struct PasswordCard: View {
    private enum Field: Hashable {
        case site, username, password
    }

    private let use: PasswordUse
    private let note: String?
    private let submit: @MainActor (PasswordEntry) async -> PasswordRefusal?
    private let takeOver: (@MainActor () -> Void)?
    private let close: @MainActor () -> Void
    @State private var site: String
    @State private var username: String
    @State private var password: String
    @State private var code: String
    @State private var keeps = true
    @State private var busy = false
    @State private var refusal: PasswordRefusal?
    @FocusState private var focused: Field?
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(
        use: PasswordUse,
        password: String = "",
        takeOver: (@MainActor () -> Void)? = nil,
        close: @escaping @MainActor () -> Void,
        submit: @escaping @MainActor (PasswordEntry) async -> PasswordRefusal?
    ) {
        self.init(use: use, prefill: VaultFormPrefill(), password: password, takeOver: takeOver, close: close, submit: submit)
    }

    init(
        use: PasswordUse,
        prefill: VaultFormPrefill,
        password: String = "",
        takeOver: (@MainActor () -> Void)? = nil,
        close: @escaping @MainActor () -> Void,
        submit: @escaping @MainActor (PasswordEntry) async -> PasswordRefusal?
    ) {
        self.use = use
        note = prefill.note
        self.takeOver = takeOver
        self.close = close
        self.submit = submit
        _site = State(initialValue: prefill.site)
        _username = State(initialValue: prefill.username)
        _password = State(initialValue: password)
        _code = State(initialValue: prefill.totp)
    }

    private var origin: String? {
        if case let .page(host, _) = use { "https://\(host)" } else { VaultContract.typedOrigin(site) }
    }

    private var codeValid: Bool { code.isEmpty || VaultTOTP.normalized(code) != nil }

    private var complete: Bool {
        guard origin != nil, codeValid else { return false }
        if case .page = use {
            return (!use.asks(for: .username) || !username.isEmpty) && (!use.asks(for: .password) || !password.isEmpty)
        }
        return !password.isEmpty
    }

    private var offersKeeping: Bool {
        if case .page = use { use.asks(for: .password) } else { false }
    }

    public var body: some View {
        SettingsPage(systemBar: false) {
            Text(use.title)
                .font(.headline)
                .foregroundStyle(Color.hmText)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("passwordCard.title")
                .outsideRowCard()
            VaultNote(note ?? use.note)
            SettingsGroup(label: nil) {
                if use.asksForSite {
                    row(M.vaultSite, note: siteNote) {
                        TextField(M.vaultKeepSitePlaceholder, text: $site)
                            #if os(iOS)
                            .keyboardType(.URL)
                            #endif
                            .focused($focused, equals: .site)
                            .accessibilityIdentifier("passwordCard.site")
                    }
                }
                if use.asks(for: .username) {
                    row(M.vaultUsername) {
                        TextField("", text: $username)
                            #if os(iOS)
                            .textContentType(.username)
                            #endif
                            .focused($focused, equals: .username)
                            .accessibilityIdentifier("passwordCard.username")
                    }
                }
                if use.asks(for: .password) {
                    row(M.vaultPassword) {
                        SecureField("", text: $password)
                            #if os(iOS)
                            .textContentType(.password)
                            #endif
                            .focused($focused, equals: .password)
                            .accessibilityIdentifier("passwordCard.password")
                    }
                }
            }
            if offersKeeping {
                SettingsGroup(label: nil) {
                    Toggle(M.passwordCardKeep, isOn: $keeps)
                        .accessibilityIdentifier("passwordCard.keep")
                }
            }
            if use == .vaultByHand {
                SettingsGroup(label: nil) {
                    VaultSecretField(label: M.vaultTOTP, value: $code, scannable: true)
                }
                if !codeValid { VaultNote(M.vaultTOTPInvalid, tone: .danger) }
                VaultNote(M.vaultWebsitesOnly)
            }
        }
        .safeAreaInset(edge: .bottom) { choices.pinnedBar("passwordCard") }
        .onAppear { focused = first }
        .interactiveDismissDisabled(busy)
    }

    private var first: Field {
        if use.asksForSite { return .site }
        return use.asks(for: .username) ? .username : .password
    }

    private var labels: [String] {
        (use.asksForSite ? [M.vaultSite] : []) + [M.vaultUsername, M.vaultPassword]
    }

    private func row(_ label: String, note: String? = nil, @ViewBuilder field: () -> some View) -> some View {
        let beside = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SL.rowTextGap))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: SL.rowGap))
        return VStack(alignment: .leading, spacing: SL.rowTextGap) {
            beside {
                ZStack(alignment: .leading) {
                    ForEach(labels, id: \.self) { name in
                        Text(name).hidden()
                    }
                    Text(label).foregroundStyle(Color.hmMuted).accessibilityHidden(true)
                }
                field()
                    .accessibilityLabel(label)
                    .foregroundStyle(Color.hmText)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
            }
            .hmType(SL.rowValue)
            if let note {
                Text(note)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(origin == nil ? Color.hmDanger : Color.hmMuted)
            }
        }
        .frame(minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: VL.buttonGap) {
            if let words = refusal?.words { VaultNote(words, tone: .danger) }
            if case .pageUnfillable = refusal, let takeOver {
                Button(M.passwordCardTakeOver) {
                    close()
                    takeOver()
                }
                .buttonStyle(.glass)
                .controlSize(.large)
                .buttonSizing(.flexible)
                .accessibilityIdentifier("passwordCard.takeOver")
            }
            ButtonPair {
                Button(use.action, action: go)
                    .prominentButton()
                    .disabled(!complete || busy)
                    .accessibilityIdentifier("passwordCard.go")
            } other: {
                Button(M.cancel, action: close)
                    .buttonStyle(.glass)
                    .disabled(busy)
                    .accessibilityIdentifier("passwordCard.cancel")
            }
        }
        .padding(.horizontal, DesignTokens.Size.composerInsetX)
        .padding(.vertical, VL.buttonGap)
    }

    private var siteNote: String? {
        if let origin { return M.vaultSiteSaved(origin) }
        return site.isEmpty ? nil : M.vaultSiteInvalid
    }

    private func go() {
        busy = true
        refusal = nil
        let entry = PasswordEntry(origin: origin, username: username, password: password, code: code, keeps: offersKeeping && keeps)
        Task {
            let refused = await submit(entry)
            busy = false
            refusal = refused
            guard refused == nil else { return }
            password = ""
            username = ""
            code = ""
            close()
        }
    }
}

@MainActor
public enum PasswordKeeper {
    public static func keep(_ entry: PasswordEntry, api: DeviceAPI, confirmKey: DeviceKeySigner) async -> PasswordRefusal? {
        await keep(entry, in: VaultAssembly.model(api: api, confirmKey: confirmKey))
    }

    static func keep(_ entry: PasswordEntry, in vault: VaultModel) async -> PasswordRefusal? {
        guard let item = entry.vaultItem else { return .cancelled }
        do {
            try await vault.add(item)
            return nil
        } catch {
            return VaultAssembly.message(error).map(PasswordRefusal.failed) ?? .cancelled
        }
    }
}

public struct PasswordAsk: Identifiable {
    let approval: PendingApproval
    let takeOver: (@MainActor () -> Void)?

    public var id: String { approval.id }

    public init(approval: PendingApproval, takeOver: (@MainActor () -> Void)?) {
        self.approval = approval
        self.takeOver = takeOver
    }
}

public struct AskedPasswordCard: View {
    private let model: DeviceActionsModel
    private let ask: PasswordAsk
    private let signIn: PendingApproval.SignIn
    private let password: String
    private let filled: @MainActor (PasswordSaid) -> Void
    private let close: @MainActor () -> Void

    public init?(model: DeviceActionsModel, ask: PasswordAsk, password: String = "", filled: @escaping @MainActor (PasswordSaid) -> Void = { _ in }, close: @escaping @MainActor () -> Void) {
        guard let signIn = ask.approval.display?.handOver?.signIn else { return nil }
        self.model = model
        self.ask = ask
        self.signIn = signIn
        self.password = password
        self.filled = filled
        self.close = close
    }

    public var body: some View {
        PasswordCard(use: .page(host: signIn.host, fields: signIn.fields), password: password, takeOver: ask.takeOver, close: close) { entry in
            switch await model.signIn(ask.approval, entry: entry) {
            case let .filled(said):
                filled(said)
                return nil
            case let .refused(code):
                return code == "BROWSER_SIGN_IN_NOT_PENDING" ? .failed(M.passwordCardRefused(code)) : .pageUnfillable(M.passwordCardRefused(code))
            case nil:
                return .failed(M.passwordCardNotSent)
            }
        }
    }
}

extension M {
    static func passwordCardPageTitle(_ host: String) -> String {
        text("登录 \(host)", ja: "\(host) にログイン", en: "Sign in to \(host)")
    }
    static var passwordCardPageNote: String {
        text(
            "直接填进正开着的登录页。模型看不到，聊天里也不留。",
            ja: "開いているログインページに直接入力します。モデルには見えず、チャットにも残りません。",
            en: "This goes straight into the sign-in page that's open. The model can't see it, and it isn't kept in the chat."
        )
    }
    static var passwordCardKeep: String {
        text("存进保险箱，下次刷脸就能用", ja: "金庫に保存して次回は Face ID で使う", en: "Save to the vault for next time with Face ID")
    }
    static var passwordCardFill: String { text("填进去", ja: "入力する", en: "Fill it in") }
    static var passwordCardTakeOver: String { text("我来操作", ja: "自分で操作", en: "Take over") }
    static var passwordCardNotSent: String {
        text("没连上 Himawari，没有填。再试一次。", ja: "Himawari につながらず、入力していません。もう一度試してください。", en: "Couldn't reach Himawari, nothing was filled. Try again.")
    }
    static func passwordCardRefused(_ code: String) -> String {
        switch code {
        case "VAULT_PAGE_CHANGED", "BROWSER_SIGN_IN_FORM_CHANGED":
            text("登录页和当时不一样了，没有填。可以自己登录。", ja: "ログインページが前と変わっているので入力していません。自分でログインできます。", en: "The sign-in page is different now, so nothing was filled. You can sign in yourself.")
        case "BROWSER_SIGN_IN_NOT_PENDING":
            text("这张卡已经不在等登录了，没有填。", ja: "このカードはもうログインを待っていないので、入力していません。", en: "This card is no longer waiting for a sign-in, so nothing was filled.")
        default:
            text("这个页面填不进去，没有填。可以自己登录。", ja: "このページには入力できませんでした。自分でログインできます。", en: "This page couldn't be filled. You can sign in yourself.")
        }
    }
}
#endif
