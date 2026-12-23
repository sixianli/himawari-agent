import Foundation
import WebKit

@MainActor
final class LocalPageNavigation: NSObject, WKNavigationDelegate {
    static func policy(for url: URL?) -> WKNavigationActionPolicy {
        let scheme = url?.scheme?.lowercased()
        return scheme == "file" || scheme == "about" ? .allow : .cancel
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(Self.policy(for: navigationAction.request.url))
    }
}
