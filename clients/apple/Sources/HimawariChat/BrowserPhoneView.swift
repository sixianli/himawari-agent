import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserPhoneView: View {
    let browser: PhoneBrowser
    let bottomInset: CGFloat
    let close: () -> Void
    let backToCloud: () -> Void
    let give: ((PhonePage) -> Void)?
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: 0) {
            BrowserHeader(close: close) {
                BrowserStatusPill(status: BrowserLiveStatus(host: browser.site, state: OwnDevice.text("browser.phone.who")))
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("browser.phone.status")
            } trailing: {
                more
            }
            page
            footer
        }
        .padding(.bottom, bottomInset)
        .background(Color.hmBackground.ignoresSafeArea())
        .modifier(BrowserLiveDialog(ask: browser.ask) { browser.answer($0, with: $1) })
        .onDisappear { browser.close() }
    }

    private var more: some View {
        GlassCircleMenu(Text(L.text("browser.live.more")), size: DesignTokens.Size.minTapTarget) {
            Button(L.text("browser.live.openAgain")) { browser.openAgain() }
            Button(L.text("browser.phone.elsewhere")) { openURL(browser.current) }
            Button(L.text("browser.phone.backToCloud"), action: backToCloud)
                .accessibilityIdentifier("browser.phone.backToCloud")
            Button(OwnDevice.text("browser.phone.forget"), role: .destructive) { Task { await browser.forgetSites() } }
                .foregroundStyle(Color.hmDanger)
        } icon: {
            Icon(.working, size: DesignTokens.IconSize.listRow)
        }
        .accessibilityIdentifier("browser.live.more")
    }

    private var page: some View {
        ZStack {
            PhoneWebPage(web: browser.web)
                .opacity(browser.failure == nil ? 1 : 0)
                .accessibilityHidden(browser.failure != nil)
                .accessibilityIdentifier("browser.phone.page")
            if let failure = browser.failure {
                notOpened(failure)
            } else if browser.loading {
                ProgressView()
                    .accessibilityIdentifier("browser.phone.loading")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
    }

    private func notOpened(_ why: String) -> some View {
        VStack(spacing: 10) {
            Text(L.format("browser.sight.notOpened", browser.site))
                .hmType(DesignTokens.TypeScale.navTitle)
                .foregroundStyle(Color.hmText)
            Text(why)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmMuted)
            Button(L.text("browser.sight.again")) { browser.openAgain() }
                .prominentButton()
                .fixedSize()
                .padding(.top, 6)
                .accessibilityIdentifier("browser.phone.again")
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(24)
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(words)
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("browser.phone.seen")
            if browser.given != .yes {
                Button {
                    guard let give else { return }
                    Task { await browser.give(give) }
                } label: {
                    Text(L.text("browser.phone.give"))
                        .frame(maxWidth: .infinity)
                }
                .prominentButton(.secondary)
                .controlSize(.large)
                .disabled(give == nil || browser.loading || browser.failure != nil || browser.given == .reading)
                .accessibilityIdentifier("browser.phone.give")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .overlay(alignment: .top) { RowSeparator() }
    }

    private var words: String {
        switch browser.given {
        case .no, .reading: L.text("browser.phone.unseen")
        case .nothingToRead: L.text("browser.phone.nothingToRead")
        case .yes: L.text("browser.phone.given")
        }
    }
}
