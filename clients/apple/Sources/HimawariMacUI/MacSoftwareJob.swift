#if os(macOS)
import AppKit
import ApplicationServices
import HimawariCore

enum MacSoftwareProblem: Error, Equatable {
    case refused(MacStepDecision)
    case systemPermissionMissing
    case ownerIsUsingTheApp
    case ownerKeepsTyping
    case noWindow
    case lookAgain
    case failed(String)
}

struct MacSoftwareView: Equatable {
    let window: MacWindow
    let title: String?
    let document: String?
    let elements: [MacElement]
}

struct MacSoftwareChange: Equatable {
    let copy: UUID?
    let textBefore: String?
    let effect: String?
}

@MainActor
final class MacSoftwareJob {
    static let tools = ["launch_app", "list_windows", "get_window_state", "click", "type_text", "hotkey"]
    static let minutes = 30
    static let windowChecks = 40
    static let smallestWindow = 100.0
    static let checkPause = Duration.milliseconds(500)
    static let longestWaitForTheOwner = Duration.seconds(60)
    static let driverAge = Duration.seconds(25 * 60)

    private let settings: () -> MacAccessSettings
    private let keptFiles: MacKeptFiles
    private var gate = MacSoftwareGate(himawari: Bundle.main.bundleIdentifier)
    private var driver: MacDriver?
    private var driverStarted = ContinuousClock.now
    private var driverApps: Set<String> = []
    private var seen: (bundleId: String, view: MacSoftwareView)?
    private var copies: [String: UUID] = [:]

    init(settings: @escaping () -> MacAccessSettings, keptFiles: MacKeptFiles) {
        self.settings = settings
        self.keptFiles = keptFiles
    }

    func allowForThisJob(_ bundleId: String) { gate.allowForThisJob(bundleId) }

    var elements: [MacElement] { seen?.view.elements ?? [] }

    func keeps(_ copy: UUID) -> Bool { copies.values.contains(copy) }

    func changeWithTheOwnersYes(_ step: MacStep) async throws -> MacSoftwareChange {
        gate.approveOnce(step)
        defer { gate.forgetApprovals() }
        return try await change(step)
    }

    func open(_ bundleId: String, file: URL?) async throws -> MacSoftwareView {
        try pass(MacStep(bundleId: bundleId, kind: .open(file: file?.path), consequence: .none))
        try await waitUntilTheOwnerLeaves(bundleId)
        let driver = try await driver(for: bundleId)
        var arguments: JSONObject = ["bundle_id": .string(bundleId)]
        if let file { arguments["urls"] = .array([.string(file.path)]) }
        let opened = try await answer(driver, "launch_app", arguments)
        guard let pid = opened.details["pid"]?.integer else { throw MacSoftwareProblem.failed(opened.text) }
        for _ in 0..<Self.windowChecks {
            for window in try await windows(driver, of: pid) {
                let view = try await read(driver, window)
                if file == nil || view.document == file.map({ PathPolicy.realPath($0.path) }) {
                    seen = (bundleId, view)
                    return view
                }
            }
            try await Task.sleep(for: Self.checkPause)
        }
        throw MacSoftwareProblem.noWindow
    }

    func look(_ bundleId: String) async throws -> MacSoftwareView {
        try pass(MacStep(bundleId: bundleId, kind: .look, consequence: .none))
        guard let seen, seen.bundleId == bundleId else { throw MacSoftwareProblem.noWindow }
        let view = try await read(try await driver(for: bundleId), seen.view.window)
        self.seen = (bundleId, view)
        return view
    }

    func change(_ asked: MacStep) async throws -> MacSoftwareChange {
        guard asked.kind.changesTheApp, seen?.bundleId == asked.bundleId else { throw MacSoftwareProblem.lookAgain }
        try await waitUntilTheOwnerLeaves(asked.bundleId)
        if case .shortcut = asked.kind {
            guard try await MacTypingPause.wait() else { throw MacSoftwareProblem.ownerKeepsTyping }
        }
        let view = try await look(asked.bundleId)
        guard let step = asked.again(in: view.elements) else { throw MacSoftwareProblem.lookAgain }
        try pass(step)
        let copy = try keepDocument(view.document)
        let driver = try await driver(for: step.bundleId)
        var arguments: JSONObject = ["pid": .number(Double(view.window.pid)), "window_id": .number(Double(view.window.id))]
        if let element = step.kind.element {
            guard let token = element.token else { throw MacSoftwareProblem.lookAgain }
            arguments["element_token"] = .string(token)
        }
        let tool: String
        switch step.kind {
        case .click:
            tool = "click"
        case let .type(text, _):
            tool = "type_text"
            arguments["text"] = .string(text)
            arguments["literal"] = .bool(true)
        case let .shortcut(keys):
            tool = "hotkey"
            arguments["keys"] = .array(keys.map { .string($0) })
        case .open, .look:
            throw MacSoftwareProblem.lookAgain
        }
        let answer = try await answer(driver, tool, arguments)
        return MacSoftwareChange(copy: copy, textBefore: step.kind.element?.value, effect: answer.effect)
    }

    func rest() async {
        let stopping = driver
        driver = nil
        driverApps = []
        await stopping?.stop()
    }

    func finish() async -> [UUID] {
        await rest()
        seen = nil
        defer { copies = [:] }
        return copies.values.filter { (try? keptFiles.finish($0)) ?? true }
    }

    private func pass(_ step: MacStep) throws {
        let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: step.bundleId)
        let decision = gate.decide(step, settings: settings(), registration: app.flatMap(MacAppRegistration.init(app:)))
        guard decision == .allowed else { throw MacSoftwareProblem.refused(decision) }
        guard MacControlGrant.allows(step.bundleId) else { throw MacSoftwareProblem.systemPermissionMissing }
    }

    private func driver(for bundleId: String) async throws -> MacDriver {
        if let driver, driverApps.contains(bundleId), ContinuousClock.now - driverStarted < Self.driverAge { return driver }
        let apps = driverApps.union([bundleId])
        await rest()
        let started = try await MacDriver.start(
            MacDriverSetup(
                executable: Bundle.main.bundleURL.appendingPathComponent(MacDriverSetup.embeddedPath),
                hostBundleId: Bundle.main.bundleIdentifier ?? "",
                apps: apps.sorted(),
                tools: Self.tools,
                minutes: Self.minutes
            ),
            clientVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        )
        driver = started
        driverStarted = .now
        driverApps = apps
        return started
    }

    private func answer(_ driver: MacDriver, _ tool: String, _ arguments: JSONObject) async throws -> MacDriverAnswer {
        let answer: MacDriverAnswer
        do {
            answer = try await driver.call(tool, arguments)
        } catch {
            await rest()
            throw error
        }
        guard !answer.failed else { throw MacSoftwareProblem.failed(answer.text) }
        return answer
    }

    private func windows(_ driver: MacDriver, of pid: Int) async throws -> [MacWindow] {
        try await answer(driver, "list_windows", ["pid": .number(Double(pid))]).windows.filter { $0.frame.height > Self.smallestWindow }
    }

    private func read(_ driver: MacDriver, _ window: MacWindow) async throws -> MacSoftwareView {
        let state = try await answer(driver, "get_window_state", [
            "pid": .number(Double(window.pid)),
            "window_id": .number(Double(window.id)),
            "tree_format": .string("elements"),
            "include_screenshot": .bool(false),
        ])
        return MacSoftwareView(window: window, title: state.windowTitle, document: document(of: window, titled: state.windowTitle), elements: state.elements)
    }

    private func waitUntilTheOwnerLeaves(_ bundleId: String) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now + Self.longestWaitForTheOwner
        while NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId {
            guard clock.now < deadline else { throw MacSoftwareProblem.ownerIsUsingTheApp }
            try await Task.sleep(for: Self.checkPause)
        }
    }

    private func keepDocument(_ path: String?) throws -> UUID? {
        guard let path, copies[path] == nil else { return nil }
        let copy = try keptFiles.keep(URL(fileURLWithPath: path), at: Date())
        copies[path] = copy
        return copy
    }

    private func document(of window: MacWindow, titled title: String?) -> String? {
        let app = AXUIElementCreateApplication(pid_t(window.pid))
        guard let windows = Self.value(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        let documents = Set(windows.filter { Self.frame(of: $0) == window.frame && (title == nil || Self.value($0, kAXTitleAttribute) as? String == title) }.map { Self.value($0, kAXDocumentAttribute) as? String })
        guard documents.count == 1, let text = documents.first ?? nil, let url = URL(string: text), url.isFileURL else { return nil }
        return PathPolicy.realPath(url.path)
    }

    private static func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    private static func frame(of window: AXUIElement) -> MacFrame? {
        guard let position = value(window, kAXPositionAttribute), let size = value(window, kAXSizeAttribute),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
        else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return MacFrame(x: origin.x, y: origin.y, width: extent.width, height: extent.height)
    }
}
#endif
