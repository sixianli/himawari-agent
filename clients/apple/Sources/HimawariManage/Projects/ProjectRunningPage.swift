#if os(macOS)
import AppKit
#endif
import HimawariCore
import HimawariDesign
import Observation
import SwiftUI
import WebKit

public struct ProjectRunning: Codable, Identifiable, Hashable, Sendable {
    public static let window = "project-program"

    let threadId: String
    var version: Int? = nil
    let name: String

    public var id: String { "\(threadId)#\(version ?? 0)" }
}

extension View {
    func projectRunning(_ running: Binding<ProjectRunning?>, access: ProjectProgramAccess) -> some View {
        #if os(iOS)
        fullScreenCover(item: running) { ProjectRunningPage(running: $0, access: access) }
        #else
        modifier(OpensProgramWindow(running: running))
        #endif
    }
}

#if os(macOS)
private struct OpensProgramWindow: ViewModifier {
    @Binding var running: ProjectRunning?
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
        content.onChange(of: running) { _, asked in
            guard let asked else { return }
            openWindow(id: ProjectRunning.window, value: asked)
            running = nil
        }
    }
}

public struct ProjectProgramWindow: View {
    private let running: ProjectRunning?
    private let projects: ProjectsStore?
    @Environment(\.dismiss) private var dismiss

    public init(running: ProjectRunning?, projects: ProjectsStore?) {
        self.running = running
        self.projects = projects
    }

    public var body: some View {
        Group {
            if let running, let projects {
                ProjectRunningPage(running: running, access: projects.program)
            } else {
                Color.clear.onAppear { dismiss() }
            }
        }
        .frame(minWidth: DesignTokens.Mac.windowMinWidth, minHeight: DesignTokens.Mac.windowMinHeight)
    }
}
#endif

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
    @ObservationIgnored private var ports: ProjectProgramPorts?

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
        } catch {
            await told(error)
        }
    }

    func close() async {
        let made = tunnel
        tunnel = nil
        dataStore = nil
        await made?.stop()
    }

    func returned() async {
        guard let tunnel, let ports else { return }
        do {
            try await show(through: tunnel, ports: ports)
        } catch {
            await told(error)
        }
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
            try await connect(view.programs)
        }
    }

    private func connect(_ programs: [ProjectProgram]) async throws {
        await close()
        let ports = ProjectProgramPorts(programs)
        let made = ProjectProgramTunnel { [threadId, access] port in
            try await access.connect(threadId, port)
        }
        tunnel = made
        self.ports = ports
        dataStore = WKWebsiteDataStore.nonPersistent()
        try await show(through: made, ports: ports)
    }

    private func show(through tunnel: ProjectProgramTunnel, ports: ProjectProgramPorts?) async throws {
        guard let ports else { throw URLError(.badURL) }
        let port = try await tunnel.start(page: ports.page, others: ports.others)
        shown = .open(ports.address(at: port))
    }

    private func told(_ error: any Error) async {
        if error is CancellationError { return }
        await close()
        if let taken = error as? ProjectProgramPortTaken {
            shown = .told(M.projectPortTaken(taken.port))
        } else {
            shown = .unreachable
        }
    }
}

struct ProjectProgramPorts: Equatable {
    let url: URL
    let page: Int
    let others: [Int]

    init?(_ programs: [ProjectProgram]) {
        guard let first = programs.first else { return nil }
        url = first.url
        page = Self.port(of: first.url)
        others = programs.dropFirst().map { Self.port(of: $0.url) }
    }

    func address(at port: Int) -> URL {
        guard port != page, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        parts.port = port
        return parts.url ?? url
    }

    private static func port(of url: URL) -> Int {
        url.port ?? (url.scheme == "https" ? 443 : 80)
    }
}

struct ProjectRunningPage: View {
    let running: ProjectRunning
    @State private var model: ProjectRunningModel
    #if os(iOS)
    @Environment(\.dismiss) private var dismiss
    #endif

    init(running: ProjectRunning, access: ProjectProgramAccess) {
        self.running = running
        _model = State(initialValue: ProjectRunningModel(threadId: running.threadId, version: running.version, access: access))
    }

    var body: some View {
        framed
            .task { await model.open() }
            .rereadsOnReturn { await model.returned() }
            .onDisappear { Task { await model.close() } }
    }

    private var framed: some View {
        #if os(macOS)
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.hmBackground)
            .navigationTitle(running.name)
        #else
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .navigationTitle(running.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(role: .close) { dismiss() }
                            .accessibilityIdentifier("project.running.close")
                    }
                }
        }
        #endif
    }

    @ViewBuilder
    private var content: some View {
        switch model.shown {
        case .starting:
            ProgressView(M.projectStarting)
        case .told(let words):
            UnavailableState(words, systemImage: "macwindow")
        case .unreachable:
            again(M.projectOpenFailed, log: nil)
        case .broken(let log):
            again(M.projectDidNotStart, log: log)
        case .open(let url):
            if let store = model.dataStore {
                ProjectProgramScreen(url: url, dataStore: store)
                    .id(url)
                    .ignoresSafeArea(edges: .bottom)
            }
        }
    }

    private func again(_ title: String, log: String?) -> some View {
        ContentUnavailableView {
            Label(wholeTitle: title, systemImage: "exclamationmark.triangle")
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
    #else
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        ask(message, buttons: [M.done], over: webView) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        ask(message, buttons: [M.done, M.cancel], over: webView, answer: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void) {
        let field = NSTextField(string: defaultText ?? "")
        field.frame.size = NSSize(width: DesignTokens.Mac.listMinWidth, height: field.fittingSize.height)
        ask(prompt, buttons: [M.done, M.cancel], field: field, over: webView) { completionHandler($0 ? field.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        guard let window = webView.window else { return completionHandler(nil) }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        Task {
            let answer = await panel.beginSheetModal(for: window)
            completionHandler(answer == .OK ? panel.urls : nil)
        }
    }

    private func ask(_ message: String, buttons: [String], field: NSTextField? = nil, over webView: WKWebView, answer: @escaping @MainActor (Bool) -> Void) {
        guard let window = webView.window else { return answer(false) }
        let alert = NSAlert()
        alert.messageText = message
        buttons.forEach { alert.addButton(withTitle: $0) }
        alert.accessoryView = field
        Task {
            let chosen = await alert.beginSheetModal(for: window)
            answer(chosen == .alertFirstButtonReturn)
        }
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
