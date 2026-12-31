import Foundation
import HimawariCore
import Observation
import SwiftUI
import WebKit

public enum PhoneWebsites {
    @MainActor static let store = WKWebsiteDataStore(forIdentifier: UUID(uuid: (0x9F, 0x3B, 0x52, 0x7E, 0x1C, 0x64, 0x4A, 0x0D, 0x8E, 0x21, 0x6B, 0x7D, 0x50, 0xC2, 0xA9, 0x14)))

    @MainActor public static func forget() async {
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
}

@MainActor
@Observable
final class PhoneBrowser: NSObject {
    private(set) var site: String
    private(set) var loading = true
    private(set) var failure: String?
    private(set) var ask: BrowserLiveAsk?
    private(set) var given: Given = .no
    @ObservationIgnored let web: WKWebView
    @ObservationIgnored private let address: URL
    @ObservationIgnored private var reply: (@MainActor (String?) -> Void)?

    enum Given: Equatable {
        case no
        case reading
        case nothingToRead
        case yes
    }

    init(_ address: URL, load: (WKWebView) -> Void) {
        self.address = address
        site = PhonePage.site(address)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = PhoneWebsites.store
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        web.allowsBackForwardNavigationGestures = true
        web.navigationDelegate = self
        web.uiDelegate = self
        load(web)
    }

    convenience init(_ address: URL) {
        self.init(address) { $0.load(URLRequest(url: address)) }
    }

    var current: URL { web.url.flatMap { PhonePage.opens($0) ? $0 : nil } ?? address }

    func openAgain() {
        failure = nil
        loading = true
        web.load(URLRequest(url: current))
    }

    func forgetSites() async {
        await PhoneWebsites.forget()
        openAgain()
    }

    func give(_ hand: (PhonePage) -> Void) async {
        guard given != .reading, let url = web.url else { return }
        given = .reading
        let text = try? await web.callAsyncJavaScript("return document.body ? document.body.innerText : ''", arguments: [:], in: nil, contentWorld: .defaultClient) as? String
        guard given == .reading else { return }
        guard let page = PhonePage(title: web.title ?? "", url: url, text: text ?? "") else {
            given = .nothingToRead
            return
        }
        hand(page)
        given = .yes
    }

    func answer(_ ask: BrowserLiveAsk, with value: String?) {
        guard self.ask?.id == ask.id else { return }
        self.ask = nil
        let reply = reply
        self.reply = nil
        reply?(value)
    }

    func close() {
        if let ask { answer(ask, with: nil) }
        web.stopLoading()
        web.navigationDelegate = nil
        web.uiDelegate = nil
    }

    private func put(_ question: BrowserLiveAsk.Question, from frame: WKFrameInfo, _ reply: @escaping @MainActor (String?) -> Void) {
        if let ask { answer(ask, with: nil) }
        self.reply = reply
        ask = BrowserLiveAsk(id: UUID().uuidString, host: frame.securityOrigin.host, box: nil, question: question)
    }

    private func failed(_ error: any Error) {
        loading = false
        let error = error as NSError
        guard error.domain == NSURLErrorDomain, error.code != NSURLErrorCancelled else { return }
        failure = error.localizedDescription
    }
}

extension PhoneBrowser: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else {
            decisionHandler(.cancel)
            return
        }
        guard !WKWebView.handlesURLScheme(scheme), !["blob", "data"].contains(scheme) else {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated { OpenElsewhere.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        loading = true
        failure = nil
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        loading = false
        given = .no
        if let url = webView.url { site = PhonePage.site(url) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        failed(error)
    }
}

extension PhoneBrowser: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        webView.load(navigationAction.request)
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        put(.alert(message), from: frame) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        put(.confirm(message), from: frame) { completionHandler($0 != nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void) {
        put(.prompt(prompt, typed: defaultText ?? ""), from: frame, completionHandler)
    }

    #if os(macOS)
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }
    #endif
}

@MainActor
private enum OpenElsewhere {
    static func open(_ url: URL) {
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }
}

#if os(iOS)
struct PhoneWebPage: UIViewRepresentable {
    let web: WKWebView

    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#else
struct PhoneWebPage: NSViewRepresentable {
    let web: WKWebView

    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#endif
