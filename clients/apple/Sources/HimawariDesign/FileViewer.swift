import SwiftUI

public struct OpenedFile: Identifiable {
    public let url: URL
    public let name: String
    public var id: String { url.absoluteString }

    public init(url: URL, name: String) {
        self.url = url
        self.name = name
    }
}

#if os(iOS)
import UIKit
import WebKit

public struct FileViewer: View {
    let opened: OpenedFile
    let closeTitle: String
    let shareTitle: String
    let close: () -> Void

    public init(opened: OpenedFile, closeTitle: String, shareTitle: String, close: @escaping () -> Void) {
        self.opened = opened
        self.closeTitle = closeTitle
        self.shareTitle = shareTitle
        self.close = close
    }

    public var body: some View {
        NavigationStack {
            LocalWebView(url: opened.url)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle(opened.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(closeTitle, action: close)
                    }
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: opened.url) {
                            Label(shareTitle, systemImage: "square.and.arrow.up")
                        }
                    }
                }
        }
    }
}

struct LocalWebView: UIViewRepresentable {
    static let ensureViewport = """
    if (!document.querySelector('meta[name=viewport]')) {
      var meta = document.createElement('meta');
      meta.name = 'viewport';
      meta.content = 'width=device-width, initial-scale=1';
      document.head.appendChild(meta);
    }
    """

    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.defaultWebpagePreferences.preferredContentMode = .mobile
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.ensureViewport, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        )
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let scheme = navigationAction.request.url?.scheme?.lowercased()
            decisionHandler(scheme == "file" || scheme == "about" ? .allow : .cancel)
        }
    }
}
#endif
