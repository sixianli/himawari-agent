import HimawariCore
import SwiftUI

#if os(iOS)
import UIKit
import WebKit

public struct FileViewer: View {
    let session: FileViewerSession

    @Environment(\.dismiss) private var dismiss
    @State private var index: Int
    @State private var chromeHidden = false
    @State private var urls: [String: URL] = [:]
    @State private var sourceIDs: Set<String> = []
    @State private var find = FileFindHandle()
    @State private var opener = OpenInHandle()
    @State private var chosen: [String: FileViewerItem] = [:]
    @State private var lineages: [String: [FileViewerVersion]] = [:]
    @State private var showingInfo = false
    @State private var showingChanges = false
    @State private var makingPDF = false
    @State private var pdfFailedOriginal: URL?

    public init(session: FileViewerSession) {
        self.session = session
        _index = State(initialValue: session.startIndex)
    }

    private var slot: FileViewerItem { session.items[index] }
    private var current: FileViewerItem { chosen[slot.id] ?? slot }
    private var currentVersions: [FileViewerVersion] { lineages[slot.id] ?? [] }
    private var currentURL: URL? { urls[current.id] }
    private var showsSource: Bool { sourceIDs.contains(current.id) }

    private var subtitle: String {
        var parts = [current.subtitle].filter { !$0.isEmpty }
        if session.items.count > 1 {
            parts.append(FileViewerText.format("position", index + 1, session.items.count))
        }
        return parts.joined(separator: " · ")
    }

    public var body: some View {
        NavigationStack {
            pages
                .background(OpenInAnchor(handle: opener))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
                .toolbarVisibility(chromeHidden ? .hidden : .visible, for: .navigationBar)
                .safeAreaInset(edge: .bottom) { modePicker.pinnedBar("file.mode") }
                .animation(.default, value: chromeHidden)
        }
        .sheet(isPresented: $showingInfo) {
            if let info = slot.info {
                NavigationStack {
                    info()
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button(FileViewerText.text("close")) { showingInfo = false }
                            }
                        }
                }
            }
        }
        .sheet(isPresented: $showingChanges) {
            if let changes = slot.changes {
                NavigationStack {
                    changes()
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button(FileViewerText.text("close")) { showingChanges = false }
                            }
                        }
                }
            }
        }
        .documentPDFFailure($pdfFailedOriginal)
        .onChange(of: index) { _, _ in chromeHidden = false }
        .task(id: slot.id) { await loadLineage(slot) }
    }

    private func loadLineage(_ item: FileViewerItem) async {
        guard let loadVersions = item.loadVersions, lineages[item.id] == nil else { return }
        if let versions = try? await loadVersions() { lineages[item.id] = versions }
    }

    @ViewBuilder
    private var pages: some View {
        if session.items.count == 1 {
            page(session.items[0], offset: 0)
        } else {
            TabView(selection: $index) {
                ForEach(Array(session.items.enumerated()), id: \.element.id) { offset, item in
                    page(item, offset: offset)
                        .tag(offset)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .ignoresSafeArea(edges: .bottom)
        }
    }

    private func page(_ slot: FileViewerItem, offset: Int) -> some View {
        let item = chosen[slot.id] ?? slot
        return FileViewerPage(
            item: item,
            showsSource: sourceIDs.contains(item.id),
            isCurrent: offset == index,
            opensSystemPreview: offset == session.startIndex,
            find: find,
            opener: opener,
            toggleChrome: { chromeHidden.toggle() },
            loaded: { urls[item.id] = $0 }
        )
        .id(item.id)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button(FileViewerText.text("close")) { dismiss() }
        }
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                Text(current.title)
                    .font(.headline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)
        }
        ToolbarItemGroup(placement: .primaryAction) {
            if makingPDF {
                ProgressView()
                    .accessibilityLabel(FileViewerText.text("sharePDFMaking"))
            } else if let currentURL, current.kind.sharesAsPDF {
                Menu {
                    DocumentShareChoices(name: current.name) { share(currentURL, as: $0) }
                } label: {
                    Label(FileViewerText.text("share"), systemImage: "square.and.arrow.up")
                }
            } else if let currentURL {
                ShareLink(item: currentURL) {
                    Label(FileViewerText.text("share"), systemImage: "square.and.arrow.up")
                }
            } else {
                Button {} label: {
                    Label(FileViewerText.text("share"), systemImage: "square.and.arrow.up")
                }
                .disabled(true)
            }
            Menu {
                if slot.changes != nil {
                    Button {
                        showingChanges = true
                    } label: {
                        Label(FileViewerText.text("changes"), systemImage: "plus.forwardslash.minus")
                    }
                    .accessibilityIdentifier("fileViewer.changes")
                }
                if slot.info != nil {
                    Button {
                        showingInfo = true
                    } label: {
                        Label(FileViewerText.text("info"), systemImage: "info.circle")
                    }
                }
                if currentVersions.count > 1 {
                    Picker(selection: Binding(
                        get: { current.id },
                        set: { id in
                            if let version = currentVersions.first(where: { $0.id == id }) { chosen[slot.id] = version.item }
                        }
                    )) {
                        ForEach(currentVersions) { version in
                            Text(FileViewerText.format("versionEntry", version.number, version.date.formatted(.dateTime.month().day().hour().minute())))
                                .tag(version.id)
                        }
                    } label: {
                        Label(FileViewerText.text("versions"), systemImage: "clock.arrow.circlepath")
                    }
                    .pickerStyle(.menu)
                }
                Button {
                    startFind()
                } label: {
                    Label(FileViewerText.text("find"), systemImage: "magnifyingglass")
                }
                .disabled(currentURL == nil || !(current.kind.findsInPlace || current.kind.findsInSource))
                Button {
                    copyAll()
                } label: {
                    Label(FileViewerText.text("copyAll"), systemImage: "doc.on.doc")
                }
                .disabled(currentURL == nil || !current.kind.canCopyText)
                Button {
                    if let currentURL { opener.present(currentURL) }
                } label: {
                    Label(FileViewerText.text("openElsewhere"), systemImage: "arrow.up.forward.app")
                }
                .disabled(currentURL == nil)
            } label: {
                Label(FileViewerText.text("more"), systemImage: "ellipsis")
            }
        }
    }

    @ViewBuilder
    private var modePicker: some View {
        if current.kind.hasSourceToggle || (current.kind == .json && showsSource), currentURL != nil, !chromeHidden {
            Picker(FileViewerText.text("viewMode"), selection: Binding(
                get: { showsSource },
                set: { setsSource in
                    if setsSource { sourceIDs.insert(current.id) } else { sourceIDs.remove(current.id) }
                }
            )) {
                Text(FileViewerText.text("preview")).tag(false)
                Text(FileViewerText.text("source")).tag(true)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            .padding(.vertical, 8)
            .background(.bar)
        }
    }

    private func startFind() {
        let id = current.id
        if current.kind.findsInSource, !sourceIDs.contains(id) {
            sourceIDs.insert(id)
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                find.present(id)
            }
        } else {
            find.present(id)
        }
    }

    private func share(_ url: URL, as format: DocumentShareFormat) {
        let item = current
        Task {
            makingPDF = format == .pdf
            defer { makingPDF = false }
            do {
                SystemShare.present([try await DocumentPDF.shareable(url, name: item.name, kind: item.kind, as: format)])
            } catch {
                pdfFailedOriginal = url
            }
        }
    }

    private func copyAll() {
        guard let url = currentURL else { return }
        Task {
            let phase = await FileTextReader.read(url, limit: copyLimit)
            guard case let .ready(result) = phase else { return }
            SystemCopy.write(result.text)
            Haptics.shared.report(.copied)
        }
    }

    private var copyLimit: Int { FileViewKind.textPreviewLimitBytes * 8 }
}

public extension View {
    func fileViewer(_ session: Binding<FileViewerSession?>) -> some View {
        sheet(item: session) { FileViewer(session: $0) }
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
    var find: FileFindHandle?
    var findID = ""

    func makeCoordinator() -> LocalPageNavigation { LocalPageNavigation() }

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
        view.isFindInteractionEnabled = true
        find?.register(findID) { [weak view] in presentFind(view?.findInteraction) }
        Task { [weak view] in
            let page = await HTMLCharset.untoldPage(at: url)
            view?.show(url, told: page)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}

extension WKWebView {
    fileprivate func show(_ url: URL, told page: Data?) {
        if let page {
            load(page, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: url)
        } else {
            loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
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
            let untold = await HTMLCharset.untoldPage(at: url)
            return await withCheckedContinuation { continuation in
                self.continuation = continuation
                page.show(url, told: untold)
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
