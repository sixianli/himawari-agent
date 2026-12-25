import HimawariCore
import HimawariDesign
import Observation
import SwiftUI
import WebKit

struct ProjectRunning: Identifiable, Hashable {
    let threadId: String
    var version: Int? = nil
    let name: String

    var id: String { "\(threadId)#\(version ?? 0)" }
}

extension View {
    func projectRunning(_ running: Binding<ProjectRunning?>, access: ProjectProgramAccess) -> some View {
        #if os(iOS)
        fullScreenCover(item: running) { ProjectRunningPage(running: $0, access: access) }
        #else
        sheet(item: running) { ProjectRunningPage(running: $0, access: access).frame(minWidth: DesignTokens.Mac.windowMinWidth, minHeight: DesignTokens.Mac.windowMinHeight) }
        #endif
    }
}

@MainActor
@Observable
final class ProjectRunningModel {
    enum Shown: Equatable {
        case starting
        case told(String)
        case broken(log: String?)
        case unreachable
        case open(URL)
    }

    nonisolated static let retryDelay = Duration.seconds(1)
    static let patience = 120

    private(set) var shown: Shown = .starting
    private(set) var dataStore: WKWebsiteDataStore?
    @ObservationIgnored private let threadId: String
    @ObservationIgnored private let version: Int?
    @ObservationIgnored private let access: ProjectProgramAccess
    @ObservationIgnored private let pause: @Sendable () async throws -> Void
    @ObservationIgnored private var tunnel: ProjectProgramTunnel?

    init(threadId: String, version: Int? = nil, access: ProjectProgramAccess, pause: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: ProjectRunningModel.retryDelay) }) {
        self.threadId = threadId
        self.version = version
        self.access = access
        self.pause = pause
    }

    func open() async {
        shown = .starting
        do {
            var view = try await access.open(threadId, version)
            var tries = 0
            while view.state == .known, view.programs.first?.state == .starting, tries < Self.patience {
                try await pause()
                view = try await access.look(threadId, version)
                tries += 1
            }
            try await settle(view)
        } catch is CancellationError {
        } catch {
            shown = .unreachable
        }
    }

    func close() {
        tunnel?.stop()
        tunnel = nil
        dataStore = nil
    }

    private func settle(_ view: ProjectProgramView) async throws {
        switch view.state {
        case .none: shown = .told(M.projectNothingToOpen)
        case .unreadable: shown = .told(M.projectUnreadable)
        case .checking: shown = .told(M.projectChecking)
        case .waiting: shown = .told(M.projectWaiting)
        case .known:
            guard let program = view.programs.first else {
                shown = .told(M.projectNothingToOpen)
                return
            }
            guard program.state == .ready else {
                shown = .broken(log: program.log)
                return
            }
            try await connect(program.url)
        }
    }

    private func connect(_ url: URL) async throws {
        close()
        let made = try ProjectProgramTunnel { [threadId, access] port in
            try await access.connect(threadId, port)
        }
        let address = try await made.start()
        let store = WKWebsiteDataStore.nonPersistent()
        store.proxyConfigurations = [address.proxy]
        tunnel = made
        dataStore = store
        shown = .open(url)
    }
}

struct ProjectRunningPage: View {
    let running: ProjectRunning
    @State private var model: ProjectRunningModel
    @Environment(\.dismiss) private var dismiss

    init(running: ProjectRunning, access: ProjectProgramAccess) {
        self.running = running
        _model = State(initialValue: ProjectRunningModel(threadId: running.threadId, version: running.version, access: access))
    }

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .navigationTitle(running.name)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(role: .close) { dismiss() }
                            .accessibilityIdentifier("project.running.close")
                    }
                }
        }
        .task { await model.open() }
        .onDisappear { model.close() }
    }

    @ViewBuilder
    private var content: some View {
        switch model.shown {
        case .starting:
            ProgressView(M.projectStarting)
        case .told(let words):
            ContentUnavailableView(words, systemImage: "macwindow")
        case .unreachable:
            again(M.projectOpenFailed, log: nil)
        case .broken(let log):
            again(M.projectDidNotStart, log: log)
        case .open(let url):
            if let store = model.dataStore {
                ProjectProgramScreen(url: url, dataStore: store)
                    .ignoresSafeArea(edges: .bottom)
            }
        }
    }

    private func again(_ title: String, log: String?) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: "exclamationmark.triangle")
        } description: {
            if let log, !log.isEmpty {
                ScrollView {
                    Text(log)
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(Color.hmMuted)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
            }
        } actions: {
            Button(M.projectTryAgain) {
                Task { await model.open() }
            }
            .prominentButton()
        }
    }
}

@MainActor
final class ProjectProgramWebGuide: NSObject, WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        webView.load(navigationAction.request)
        return nil
    }

    #if os(iOS)
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: M.done, style: .default) { _ in completionHandler() })
        guard present(alert, over: webView) else { return completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: M.cancel, style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: M.done, style: .default) { _ in completionHandler(true) })
        guard present(alert, over: webView) else { return completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: M.cancel, style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: M.done, style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text ?? "") })
        guard present(alert, over: webView) else { return completionHandler(nil) }
    }

    private func present(_ alert: UIAlertController, over webView: WKWebView) -> Bool {
        var top = webView.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        guard let top else { return false }
        top.present(alert, animated: true)
        return true
    }
    #endif

    static func view(url: URL, dataStore: WKWebsiteDataStore, guide: ProjectProgramWebGuide) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = dataStore
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.uiDelegate = guide
        view.allowsBackForwardNavigationGestures = true
        view.load(URLRequest(url: url))
        return view
    }
}

#if os(iOS)
struct ProjectProgramScreen: UIViewRepresentable {
    let url: URL
    let dataStore: WKWebsiteDataStore

    func makeCoordinator() -> ProjectProgramWebGuide { ProjectProgramWebGuide() }

    func makeUIView(context: Context) -> WKWebView {
        ProjectProgramWebGuide.view(url: url, dataStore: dataStore, guide: context.coordinator)
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
#else
struct ProjectProgramScreen: NSViewRepresentable {
    let url: URL
    let dataStore: WKWebsiteDataStore

    func makeCoordinator() -> ProjectProgramWebGuide { ProjectProgramWebGuide() }

    func makeNSView(context: Context) -> WKWebView {
        ProjectProgramWebGuide.view(url: url, dataStore: dataStore, guide: context.coordinator)
    }

    func updateNSView(_ view: WKWebView, context: Context) {}
}
#endif
