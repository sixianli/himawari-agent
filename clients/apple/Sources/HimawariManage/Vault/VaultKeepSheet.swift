#if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
import HimawariCore
import HimawariDesign
import SwiftUI

public struct VaultKeepSheet: View {
    private let store: @MainActor (VaultItemValues) async -> String?
    private let kept: @MainActor () -> Void
    private let close: @MainActor () -> Void
    @State private var site = ""
    @State private var username = ""
    @State private var password: String
    @State private var busy = false
    @State private var failure: String?
    @FocusState private var atSite: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner, password: String, kept: @escaping @MainActor () -> Void, close: @escaping @MainActor () -> Void) {
        let vault = VaultAssembly.model(api: api, confirmKey: confirmKey)
        self.init(password: password, kept: kept, close: close) { values in
            do {
                try await vault.add(values)
                return nil
            } catch {
                return VaultAssembly.message(error) ?? ""
            }
        }
    }

    public init(password: String, kept: @escaping @MainActor () -> Void, close: @escaping @MainActor () -> Void, store: @escaping @MainActor (VaultItemValues) async -> String?) {
        self.store = store
        self.kept = kept
        self.close = close
        _password = State(initialValue: password)
    }

    private var origin: String? { VaultContract.typedOrigin(site) }

    public var body: some View {
        SettingsPage(systemBar: false) {
            Text(M.vaultKeepTitle)
                .font(.headline)
                .foregroundStyle(Color.hmText)
                .frame(maxWidth: .infinity)
                .accessibilityAddTraits(.isHeader)
                .outsideRowCard()
            VaultNote(M.vaultKeepNote)
            SettingsGroup(label: nil) {
                row(M.vaultSite, note: siteNote) {
                    TextField(M.vaultKeepSitePlaceholder, text: $site)
                        #if os(iOS)
                        .keyboardType(.URL)
                        #endif
                        .focused($atSite)
                        .accessibilityIdentifier("vaultKeep.site")
                }
                row(M.vaultUsername) {
                    TextField("", text: $username)
                        #if os(iOS)
                        .textContentType(.username)
                        #endif
                        .accessibilityIdentifier("vaultKeep.username")
                }
                row(M.vaultPassword) {
                    SecureField("", text: $password)
                        #if os(iOS)
                        .textContentType(.password)
                        #endif
                        .accessibilityIdentifier("vaultKeep.password")
                }
            }
        }
        .safeAreaInset(edge: .bottom) { choices.pinnedBar("vaultKeep") }
        .onAppear { atSite = true }
        .interactiveDismissDisabled(busy)
    }

    private func row(_ label: String, note: String? = nil, @ViewBuilder field: () -> some View) -> some View {
        let beside = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: SL.rowTextGap))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: SL.rowGap))
        return VStack(alignment: .leading, spacing: SL.rowTextGap) {
            beside {
                ZStack(alignment: .leading) {
                    ForEach([M.vaultSite, M.vaultUsername, M.vaultPassword], id: \.self) { name in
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
            if let failure { VaultNote(failure, tone: .danger) }
            HStack(spacing: VL.buttonGap) {
                Button(M.cancel, action: close)
                    .buttonStyle(.glass)
                    .controlSize(.large)
                    .buttonSizing(.flexible)
                    .disabled(busy)
                    .accessibilityIdentifier("vaultKeep.cancel")
                Button(M.vaultSave, action: save)
                    .prominentButton()
                    .controlSize(.large)
                    .buttonSizing(.flexible)
                    .disabled(origin == nil || password.isEmpty || busy)
                    .accessibilityIdentifier("vaultKeep.save")
            }
        }
        .padding(.horizontal, DesignTokens.Size.composerInsetX)
        .padding(.vertical, VL.buttonGap)
    }

    private var siteNote: String? {
        if let origin { return M.vaultSiteSaved(origin) }
        return site.isEmpty ? nil : M.vaultSiteInvalid
    }

    private func save() {
        guard let origin else { return }
        var values = ["password": password]
        if !username.isEmpty { values["username"] = username }
        let name = String(origin.dropFirst("https://".count).prefix(VaultContract.nameCharacters))
        busy = true
        failure = nil
        Task {
            let refused = await store(VaultItemValues(name: name, kind: .login, origins: [origin], values: values, backgroundAllowed: false))
            busy = false
            if let refused {
                failure = refused.isEmpty ? nil : refused
                return
            }
            password = ""
            username = ""
            kept()
        }
    }
}
#endif
