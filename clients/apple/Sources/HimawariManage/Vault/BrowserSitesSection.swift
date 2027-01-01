#if canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
import Foundation
import HimawariCore
import HimawariDesign
import Observation
import SwiftUI

@MainActor
@Observable
final class BrowserSitesModel {
    enum Phase: Equatable {
        case loading
        case ready
        case failed
    }

    private(set) var phase: Phase = .loading
    private(set) var sites: [BrowserSignedInSite] = []
    private(set) var kept: [BrowserKeptSite] = []
    private(set) var signingOut: String? = nil
    private(set) var signOutFailed: String? = nil
    private(set) var clearing: BrowserKeptSitesClearing? = nil
    private(set) var clearFailed: BrowserKeptSitesClearing? = nil
    @ObservationIgnored private let api: DeviceAPI

    init(api: DeviceAPI) {
        self.api = api
    }

    #if DEBUG
    init(signedIn: [BrowserSignedInSite], kept: [BrowserKeptSite]) {
        api = DeviceAPI(http: DeviceHTTPClient())
        sites = signedIn
        self.kept = kept
        phase = .ready
    }
    #endif

    func load() async {
        do {
            async let signedIn = api.browserSignedInSites()
            async let left = api.browserKeptSites()
            (sites, kept) = try await (signedIn, left)
            phase = .ready
        } catch {
            phase = .failed
        }
    }

    func signOut(_ host: String) async {
        signingOut = host
        defer { signingOut = nil }
        do {
            sites = try await api.signOutBrowserSite(host: host)
            signOutFailed = nil
        } catch {
            signOutFailed = host
        }
    }

    func clear(_ asked: BrowserKeptSitesClearing) async {
        clearing = asked
        defer { clearing = nil }
        do {
            kept = try await api.clearBrowserKeptSites(asked)
            clearFailed = nil
        } catch {
            clearFailed = asked
        }
    }
}

struct BrowserSitesSection: View {
    let model: BrowserSitesModel
    @State private var confirmingClearAll = false

    var body: some View {
        switch model.phase {
        case .loading:
            EmptyView()
        case .failed:
            Section {
                VaultNote(M.browserSitesFailed)
            } header: {
                Text(M.browserSitesTitle).foregroundStyle(Color.hmMuted)
            }
        case .ready:
            if !model.sites.isEmpty {
                Section {
                    ForEach(model.sites) { site in
                        row(site)
                    }
                } header: {
                    Text(M.browserSitesTitle).foregroundStyle(Color.hmMuted)
                } footer: {
                    Text(M.browserSitesFooter).foregroundStyle(Color.hmMuted)
                }
            }
            if !model.kept.isEmpty { keptSites }
        }
    }

    private var keptSites: some View {
        Section {
            ForEach(model.kept) { site in
                keptRow(site)
            }
            Button(role: .destructive) { confirmingClearAll = true } label: {
                Text(M.browserKeptClearAll).foregroundStyle(Color.hmDanger)
            }
                .disabled(model.clearing != nil)
                .accessibilityIdentifier("vault.keptSite.clearAll")
                .confirmationDialog(M.browserKeptClearAllConfirm, isPresented: $confirmingClearAll, titleVisibility: .visible) {
                    Button(M.browserKeptClearAll, role: .destructive) { Task { await model.clear(.everything) } }
                }
            if model.clearFailed == .everything { VaultNote(M.browserKeptClearFailed, tone: .danger) }
        } header: {
            Text(M.browserKeptTitle).foregroundStyle(Color.hmMuted)
        } footer: {
            Text(M.browserKeptFooter).foregroundStyle(Color.hmMuted)
        }
    }

    private func keptRow(_ site: BrowserKeptSite) -> some View {
        HStack(spacing: SL.rowGap) {
            SettingsRow(
                icon: .world,
                service: .site(site.host),
                title: site.host,
                detail: Timestamp.parse(site.usedAt).map { M.browserKeptSince(M.dayAndTime($0, now: Date(), calendar: .current)) },
                warning: model.clearFailed == .site(site.host) ? M.browserKeptClearFailed : nil)
                .accessibilityElement(children: .combine)
            Button(M.browserKeptClear) {
                Task { await model.clear(.site(site.host)) }
            }
            .buttonStyle(.bordered)
            .disabled(model.clearing != nil)
            .accessibilityIdentifier("vault.keptSite.clear")
            .accessibilityLabel(M.browserKeptClearLabel(site.host))
        }
    }

    private func row(_ site: BrowserSignedInSite) -> some View {
        HStack(spacing: SL.rowGap) {
            SettingsRow(
                icon: .world,
                service: .site(site.host),
                title: site.host,
                detail: since(site),
                warning: model.signOutFailed == site.host ? M.browserSiteSignOutFailed : nil)
                .accessibilityElement(children: .combine)
            Button(M.browserSiteSignOut) {
                Task { await model.signOut(site.host) }
            }
            .buttonStyle(.bordered)
            .disabled(model.signingOut != nil)
            .accessibilityIdentifier("vault.browserSite.signOut")
            .accessibilityLabel(M.browserSiteSignOutLabel(site.host))
        }
    }

    private func since(_ site: BrowserSignedInSite) -> String? {
        Timestamp.parse(site.signedInAt).map { M.browserSiteSince(M.dayAndTime($0, now: Date(), calendar: .current)) }
    }
}

extension M {
    static var browserSitesTitle: String {
        text("浏览器里登录着的网站", ja: "ブラウザでログイン中のサイト", en: "Signed in to in the browser")
    }
    static var browserSitesFooter: String {
        text("云端浏览器里还留着登录信息的网站。不存密码，模型也看不到；退出登录就清掉。", ja: "クラウドのブラウザにログイン情報が残っているサイトです。パスワードは保存せず、モデルにも見せません。ログアウトで消えます。", en: "Sites the cloud browser is still signed in to. No password is stored and the model never sees it; signing out clears it.")
    }
    static var browserSitesFailed: String {
        text(
            "现在读不到云端电脑的浏览器里留着什么，稍后下拉刷新再试。",
            ja: "クラウドのパソコンのブラウザに何が残っているか、今は読めません。あとで引っ張って更新してください。",
            en: "Can't read the cloud computer's browser right now. Pull to refresh later."
        )
    }
    static var browserSiteSignOut: String { text("退出登录", ja: "ログアウト", en: "Sign out") }
    static var browserSiteSignOutFailed: String {
        text("没退出成功，再试一次", ja: "ログアウトできませんでした。もう一度試してください", en: "Couldn't sign out. Try again")
    }
    static func browserSiteSignOutLabel(_ host: String) -> String {
        text("退出 \(host) 的登录", ja: "\(host) からログアウト", en: "Sign out of \(host)")
    }
    static var browserKeptTitle: String {
        text("没登录、留着东西的网站", ja: "ログインせずに中身が残っているサイト", en: "Sites holding things without a sign-in")
    }
    static var browserKeptFooter: String {
        text("例如放好的购物车、选过的店铺。清掉以后，再打开就是空的。", ja: "入れたままのカートや選んだ店舗などです。消すと、次に開いたときは空になります。", en: "A cart you haven't paid for, a store you picked. Once cleared, the site opens empty.")
    }
    static var browserKeptClear: String { text("清掉", ja: "消す", en: "Clear") }
    static func browserKeptClearLabel(_ host: String) -> String {
        text("清掉 \(host) 留着的东西", ja: "\(host) に残っている中身を消す", en: "Clear what \(host) is holding")
    }
    static var browserKeptClearAll: String { text("全部清掉", ja: "すべて消す", en: "Clear all") }
    static var browserKeptClearAllConfirm: String {
        text("这些网站里留着的东西都会删掉，找不回来。", ja: "これらのサイトに残っている中身をすべて消します。元に戻せません。", en: "Everything these sites are holding will be deleted for good.")
    }
    static var browserKeptClearFailed: String {
        text("没清成功，再试一次", ja: "消せませんでした。もう一度試してください", en: "Couldn't clear it. Try again")
    }
    static func browserKeptSince(_ when: String) -> String {
        text("\(when)用过", ja: "\(when)に使用", en: "Last used \(when)")
    }
    static func browserSiteSince(_ when: String) -> String {
        text("\(when)登录的", ja: "\(when)にログイン", en: "Signed in \(when)")
    }
}
#endif
