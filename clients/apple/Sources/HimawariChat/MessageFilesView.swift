import HimawariCore
import HimawariDesign
import SwiftUI
#if os(iOS)
import UIKit
import WebKit
#endif

enum MessageFileStyle {
    static func icon(_ kind: OwnerFile.Kind) -> IconName {
        switch kind {
        case .document, .pdf, .other: .fileText
        case .data: .fileSpreadsheet
        case .image: .photo
        case .web: .world
        case .code: .code
        }
    }

    static func detail(_ file: MessageFile) -> String {
        let size = ByteCountFormatter.string(fromByteCount: Int64(file.sizeBytes), countStyle: .file)
        return file.playsInWebView ? L.format("chat.file.detail.play", size) : size
    }
}

struct MessageFilesView: View {
    let files: [MessageFile]
    let opening: String?
    let open: (MessageFile) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            ForEach(files) { file in
                Button {
                    open(file)
                } label: {
                    HStack(spacing: DesignTokens.Chat.listMarkerGap) {
                        Icon(MessageFileStyle.icon(file.kind), size: DesignTokens.IconSize.listRow)
                            .foregroundStyle(Color.hmSun)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.name)
                                .font(.body)
                                .foregroundStyle(.primary)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Text(MessageFileStyle.detail(file))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        if opening == file.fileId { ProgressView() }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
                .tint(Color.hmSun)
                .disabled(opening != nil)
                .accessibilityLabel(Text("\(file.name), \(MessageFileStyle.detail(file))"))
            }
        }
    }
}

struct OpenedFile: Identifiable {
    let url: URL
    let name: String
    var id: String { url.absoluteString }
}

#if os(iOS)
struct FileViewer: View {
    let opened: OpenedFile
    let close: () -> Void

    var body: some View {
        NavigationStack {
            LocalWebView(url: opened.url)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle(opened.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L.text("chat.file.close"), action: close)
                    }
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: opened.url) {
                            Label(L.text("chat.file.share"), systemImage: "square.and.arrow.up")
                        }
                    }
                }
        }
    }
}

struct LocalWebView: UIViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.allowsInlineMediaPlayback = true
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
