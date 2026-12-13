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
    private(set) var signingOut: String? = nil
    private(set) var signOutFailed: String? = nil
    @ObservationIgnored private let api: DeviceAPI

    init(api: DeviceAPI) {
        self.api = api
    }

    func load() async {
        do {
            sites = try await api.browserSignedInSites()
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
}

struct BrowserSitesSection: View {
    let model: BrowserSitesModel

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
                .accessibilityIdentifier("vault.browserSites")
            }
        }
    }

    private func row(_ site: BrowserSignedInSite) -> some View {
        HStack(spacing: SL.rowGap) {
            SettingsRow(
                icon: .world,
                title: site.host,
                detail: since(site),
                warning: model.signOutFailed == site.host ? M.browserSiteSignOutFailed : nil)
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
        text(
            "这些是你在云端电脑的浏览器里接手登录过、或在 App 里填过账号密码的网站，浏览器里还留着它们的登录信息（cookie）。登录信息只在那台云端电脑里，不存密码，也不给模型看。退出登录会清掉这个网站在浏览器里的登录信息。",
            ja: "クラウドのパソコンのブラウザで、あなたが代わりにログインしたか App でアカウントを入力したサイトのうち、ログイン情報（cookie）がまだ残っているものです。ログイン情報はそのパソコンの中だけにあり、パスワードは保存せず、モデルにも見せません。ログアウトするとこのサイトのログイン情報をブラウザから消します。",
            en: "Sites you signed in to yourself in your cloud computer's browser, or typed an account for in the app, that the browser still keeps sign-in data (cookies) for. That data stays on that cloud computer; no password is stored and the model never sees it. Signing out clears this site's sign-in data from the browser."
        )
    }
    static var browserSitesFailed: String {
        text(
            "现在读不到云端电脑浏览器里的登录，稍后下拉刷新再试。",
            ja: "クラウドのパソコンのブラウザのログイン状態を今は読めません。あとで引っ張って更新してください。",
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
    static func browserSiteSince(_ when: String) -> String {
        text("\(when)登录的", ja: "\(when)にログイン", en: "Signed in \(when)")
    }
}
#endif
