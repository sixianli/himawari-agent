#if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserSignInSheet: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let signIn: PendingApproval.SignIn
    let close: () -> Void
    @State private var username = ""
    @State private var password = ""
    @State private var save = false
    @State private var sending = false
    @State private var failure: String?

    private var values: [BrowserSignInField: String] {
        var values: [BrowserSignInField: String] = [:]
        if signIn.fields.contains(.username) { values[.username] = username }
        if signIn.fields.contains(.password) { values[.password] = password }
        return values
    }

    private var complete: Bool { !values.isEmpty && values.values.allSatisfy { !$0.isEmpty } }

    var body: some View {
        SettingsPage(systemBar: false) {
            SheetHeader(title: M.browserSignInTitle(signIn.host), leading: .close, action: close)
            VaultNote(M.browserSignInPrivacy)
            SettingsGroup(label: nil) {
                if signIn.fields.contains(.username) {
                    VaultFieldRow(label: M.vaultUsername) {
                        TextField("", text: $username)
                            #if os(iOS)
                            .textContentType(.username)
                            #endif
                            .accessibilityIdentifier("browserSignIn.username")
                    }
                }
                if signIn.fields.contains(.password) {
                    VaultFieldRow(label: M.vaultPassword) {
                        SecureField("", text: $password)
                            #if os(iOS)
                            .textContentType(.password)
                            #endif
                            .accessibilityIdentifier("browserSignIn.password")
                    }
                    Toggle(M.browserSignInSave, isOn: $save)
                        .accessibilityIdentifier("browserSignIn.save")
                }
            }
            if let failure { VaultNote(failure, tone: .danger) }
            Button(action: fill) { Text(M.browserSignInFill) }
                .prominentButton()
                .controlSize(.large)
                .buttonSizing(.flexible)
                .disabled(!complete || sending)
                .accessibilityIdentifier("browserSignIn.fill")
                .outsideRowCard()
            VaultNote(M.browserSignInAfter)
        }
    }

    private func fill() {
        let typed = values
        sending = true
        failure = nil
        Task {
            defer { sending = false }
            switch await model.signIn(approval, values: typed) {
            case .filled:
                if save { await model.saveLogin(host: signIn.host, values: typed) }
                username = ""
                password = ""
                close()
            case .refused(let code):
                failure = M.browserSignInRefused(code)
            case nil:
                failure = M.browserSignInNotSent
            }
        }
    }
}

extension M {
    static func browserSignInTitle(_ host: String) -> String {
        text("登录 \(host)", ja: "\(host) にログイン", en: "Sign in to \(host)")
    }
    static var browserSignInPrivacy: String {
        text(
            "直接填进你云端浏览器里的登录页并提交，Himawari 和模型都看不到，也不写进记录。",
            ja: "クラウドのブラウザのログインページに直接入力して送信します。Himawari もモデルも見られず、記録にも残りません。",
            en: "This goes straight into the sign-in page in your cloud browser and is submitted. Neither Himawari nor the model can see it, and it isn't written to any record."
        )
    }
    static var browserSignInSave: String {
        text("存进保险箱，下次刷脸就能用", ja: "金庫に保存して次回は Face ID で使う", en: "Save to the vault for next time with Face ID")
    }
    static var browserSignInFill: String { text("填进去", ja: "入力する", en: "Fill it in") }
    static var browserSignInAfter: String {
        text(
            "填完如果网站要拖滑块或扫码，还会请你接手那一步。",
            ja: "入力後にスライダーや QR コードが必要なら、その手順はあなたにお願いします。",
            en: "If the site then asks for a slider or a QR code, Himawari will ask you to take over that step."
        )
    }
    static var browserSignInNotSent: String {
        text("没连上 Himawari，没有填。再试一次。", ja: "Himawari につながらず、入力していません。もう一度試してください。", en: "Couldn't reach Himawari, nothing was filled. Try again.")
    }
    static func browserSignInRefused(_ code: String) -> String {
        switch code {
        case "VAULT_PAGE_CHANGED":
            text("页面变了，没有填。关掉这里点“我来操作”自己登录。", ja: "ページが変わったので入力していません。閉じて「自分で操作」から自分でログインしてください。", en: "The page changed, so nothing was filled. Close this and tap “Take over” to sign in yourself.")
        case "BROWSER_SIGN_IN_FORM_CHANGED":
            text("登录页和当时不一样了，没有填。关掉这里点“我来操作”自己登录。", ja: "ログインページが前と変わっているので入力していません。閉じて「自分で操作」からログインしてください。", en: "The sign-in page is different now, so nothing was filled. Close this and tap “Take over” to sign in yourself.")
        case "BROWSER_SIGN_IN_NOT_PENDING":
            text("这张卡已经不在等登录了，没有填。", ja: "このカードはもうログインを待っていないので、入力していません。", en: "This card is no longer waiting for a sign-in, so nothing was filled.")
        default:
            text("这个页面填不进去，没有填。关掉这里点“我来操作”自己登录。", ja: "このページには入力できませんでした。閉じて「自分で操作」から自分でログインしてください。", en: "This page couldn't be filled. Close this and tap “Take over” to sign in yourself.")
        }
    }
}
#endif
