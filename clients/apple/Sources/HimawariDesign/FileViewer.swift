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

#if os(iOS)
@MainActor
public enum HTMLSnapshot {
    public static func image(of url: URL, size: CGSize) async -> UIImage? {
        await Loader().run(url: url, size: size)
    }

    @MainActor
    private final class Loader: NSObject, WKNavigationDelegate {
        private var continuation: CheckedContinuation<UIImage?, Never>?
        private var view: WKWebView?

        func run(url: URL, size: CGSize) async -> UIImage? {
            let configuration = WKWebViewConfiguration()
            configuration.defaultWebpagePreferences.allowsContentJavaScript = true
            configuration.defaultWebpagePreferences.preferredContentMode = .mobile
            configuration.userContentController.addUserScript(
                WKUserScript(source: LocalWebView.ensureViewport, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            )
            let page = WKWebView(frame: CGRect(origin: .zero, size: size), configuration: configuration)
            page.navigationDelegate = self
            view = page
            return await withCheckedContinuation { continuation in
                self.continuation = continuation
                page.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            Task {
                try? await Task.sleep(for: .milliseconds(500))
                finish(try? await webView.takeSnapshot(configuration: nil))
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            finish(nil)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
            finish(nil)
        }

        private func finish(_ image: UIImage?) {
            continuation?.resume(returning: image)
            continuation = nil
            view = nil
        }
    }
}
#endif
