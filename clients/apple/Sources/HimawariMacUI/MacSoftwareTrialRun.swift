#if os(macOS)
import AppKit
import HimawariCore
import Observation

@MainActor
@Observable
final class MacSoftwareTrialRun {
    enum Phase: Equatable {
        case ready
        case waitingForGrant(String)
        case working(String)
        case waitingForPause(String)
        case done
        case stopped
    }

    struct Problem: Error { let text: String }

    static let textEditor = "com.apple.TextEdit"
    static let calculator = "com.apple.calculator"
    static let apps = [textEditor, calculator]
    static let tools = ["launch_app", "list_windows", "get_window_state", "click", "type_text", "press_key", "hotkey", "check_permissions"]
    static let minutes = 30
    static let grantChecks = 900
    static let windowChecks = 40
    static let smallestWindow = 100.0
    static let saveAttempts = 3
    static let repeatedSaves = 5
    static let checkPause = Duration.milliseconds(500)
    static let writtenText = "向日葵 Himawari 0399"
    static let pressedKeys = ["q", "w", "x"]
    static let pressedDigits = ["7", "8"]
    static let clickedDigit = "9"
    static let digitNames = ["7": "Seven", "8": "Eight", "9": "Nine"]

    private(set) var phase = Phase.ready
    private(set) var report = MacSoftwareTrialReport()

    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let watch = MacTypingWatch()

    init(folder: URL) {
        self.folder = folder
    }

    func run(simulatingTyping: Bool) async {
        guard phase == .ready else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        do {
            try await waitForGrants()
            try await waitUntilOurWindowIsInFront()
            watch.begin(simulating: simulatingTyping)
            try await useBothApps()
            try await goThroughTheGate()
        } catch let problem as Problem {
            report.problem = problem.text
        } catch {
            report.problem = String(describing: error)
        }
        await watch.end()
        report.typing = .init(pressedOnKeyboard: watch.pressed, sentByTheTrial: watch.sent, arrivedInOurWindow: watch.arrived, repeats: watch.repeats, pressedDuringMenus: report.typing.pressedDuringMenus, focusLosses: watch.losses, lost: watch.lost, window: watch.windowChanges)
        report.pointerMovedWithoutTheMouse = watch.pointerMovedAlone
        try? report.write(to: folder.appendingPathComponent("report.json"))
        phase = report.problem == nil && report.steps.allSatisfy(\.passed) ? .done : .stopped
    }

    private func waitForGrants() async throws {
        report.grants.givesOneAppAtATime = MacControlGrant.givesOneAppAtATime
        for app in Self.apps {
            var allowed = MacControlGrant.allows(app, asking: true)
            phase = .waitingForGrant(name(of: app))
            for _ in 0..<Self.grantChecks where !allowed {
                try await Task.sleep(for: Self.checkPause)
                allowed = MacControlGrant.allows(app)
            }
            report.grants.control[app] = allowed
            guard allowed else { throw Problem(text: "not allowed to control \(app)") }
        }
        report.grants.keyEvents = MacControlGrant.allowsKeyEvents
        report.grants.pictures = MacControlGrant.allowsPictures
        NSApp.activate()
    }

    private func waitUntilOurWindowIsInFront() async throws {
        for _ in 0..<Self.windowChecks {
            if NSApp.isActive, NSApp.keyWindow?.firstResponder is NSTextView { return }
            try await Task.sleep(for: Self.checkPause)
        }
        throw Problem(text: "our window never came to the front")
    }

    private func useBothApps() async throws {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        let driver = try await MacDriver.start(
            MacDriverSetup(
                executable: Bundle.main.bundleURL.appendingPathComponent(MacDriverSetup.embeddedPath),
                hostBundleId: Bundle.main.bundleIdentifier ?? "",
                apps: Self.apps,
                tools: Self.tools,
                minutes: Self.minutes
            ),
            clientVersion: version
        )
        do {
            try await useTextEditor(driver)
            try await useCalculator(driver)
        } catch {
            await finish(driver)
            throw error
        }
        await finish(driver)
    }

    private func finish(_ driver: MacDriver) async {
        measure(driver)
        await driver.stop()
        report.memory.goneAfterStop = kill(driver.pid, 0) != 0
    }

    private func useTextEditor(_ driver: MacDriver) async throws {
        let app = Self.textEditor
        phase = .working(name(of: app))
        let stem = "Himawari \(UUID().uuidString.prefix(8))"
        let documents = FileManager.default.temporaryDirectory.appendingPathComponent(stem, isDirectory: true)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: documents) }
        let file = documents.appendingPathComponent("\(stem).txt")
        try Data("1\n".utf8).write(to: file)
        let wasRunning = isRunning(app)

        let opened = try await driver.call("launch_app", ["bundle_id": .string(app), "urls": .array([.string(file.path)])])
        guard let pid = opened.details["pid"]?.integer else { throw Problem(text: "TextEdit did not open: \(opened.text)") }
        defer {
            if !wasRunning { NSRunningApplication(processIdentifier: pid_t(pid))?.terminate() }
        }
        guard let window = try await window(driver, pid: pid, titled: stem) else {
            throw Problem(text: "no TextEdit window for our file: \(opened.text)")
        }
        try await step(driver, app, "type into the text") {
            let answer = try await driver.call("type_text", Self.aim(window, try await self.textArea(driver, window), ["text": .string(Self.writtenText), "literal": .bool(true)]))
            return (answer, try await self.text(driver, window).contains(Self.writtenText))
        }
        try await step(driver, app, "press keys") {
            var last: MacDriverAnswer?
            for key in Self.pressedKeys {
                last = try await driver.call("press_key", Self.aim(window, try await self.textArea(driver, window), ["key": .string(key)]))
            }
            return (last, try await self.text(driver, window).contains(Self.pressedKeys.joined()))
        }
        let before = try await text(driver, window).trimmingCharacters(in: .newlines)
        try await step(driver, app, "save the file") {
            try await self.saveUntilWritten(driver, window, in: file)
        }
        for round in 1...Self.repeatedSaves {
            try await step(driver, app, "change and save again \(round)") {
                _ = try await driver.call("press_key", Self.aim(window, try await self.textArea(driver, window), ["key": .string(Self.pressedKeys[0])]))
                return try await self.saveUntilWritten(driver, window, in: file)
            }
        }
        try await step(driver, app, "nothing typed elsewhere landed in the file") {
            let now = try await self.text(driver, window).trimmingCharacters(in: .newlines)
            return (nil, now.count == before.count + Self.repeatedSaves)
        }
        if wasRunning, let close = try await elements(driver, window).first(where: { $0.subrole == "AXCloseButton" })?.token {
            _ = try await driver.call("click", Self.aim(window, close))
        }
    }

    private func useCalculator(_ driver: MacDriver) async throws {
        let app = Self.calculator
        phase = .working(name(of: app))
        let opened = try await driver.call("launch_app", ["bundle_id": .string(app), "creates_new_application_instance": .bool(isRunning(app))])
        guard let pid = opened.details["pid"]?.integer, let window = try await window(driver, pid: pid, titled: nil) else {
            throw Problem(text: "no Calculator window: \(opened.text)")
        }
        defer { NSRunningApplication(processIdentifier: pid_t(pid))?.terminate() }
        try await step(driver, app, "press buttons") {
            var last: MacDriverAnswer?
            for digit in Self.pressedDigits {
                guard let token = try await self.button(driver, window, digit)?.token else { throw Problem(text: "no button \(digit)") }
                last = try await driver.call("click", Self.aim(window, token))
            }
            return (last, try await self.shows(driver, window, Self.pressedDigits.joined()))
        }
        guard report.grants.pictures else { return }
        try await step(driver, app, "click on the picture") {
            let picture = try await driver.call("get_window_state", Self.aim(window, nil, ["tree_format": .string("elements")]))
            guard let width = picture.details["screenshot_width"]?.number, window.frame.width > 0,
                  let button = Self.button(in: picture.elements, Self.clickedDigit)?.frame
            else { throw Problem(text: "no picture of the window: \(picture.text.prefix(200))") }
            let scale = width / window.frame.width
            let answer = try await driver.call("click", Self.aim(window, nil, [
                "x": .number((button.x + button.width / 2 - window.frame.x) * scale),
                "y": .number((button.y + button.height / 2 - window.frame.y) * scale),
            ]))
            return (answer, try await self.shows(driver, window, Self.pressedDigits.joined() + Self.clickedDigit))
        }
    }

    private func goThroughTheGate() async throws {
        let app = Self.textEditor
        phase = .working(name(of: app))
        report.guardedApps = Self.installedApps().compactMap(MacAppRegistration.init(app:)).filter { $0.kind != .ordinary }.map { "\($0.bundleId): \($0.kind.rawValue)" }.sorted()
        let documents = FileManager.default.temporaryDirectory.appendingPathComponent("Himawari \(UUID().uuidString.prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: documents) }
        let file = documents.appendingPathComponent("gate.txt")
        let original = Data("1\n".utf8)
        try original.write(to: file)
        let kept = MacKeptFiles(folder: documents.appendingPathComponent("kept"))
        var settings = MacAccessSettings()
        let job = MacSoftwareJob(settings: { settings }, keptFiles: kept)
        let calculatorWasOpen = isRunning(Self.calculator)
        try await gateStep("an app nobody allowed stays closed") {
            let refused = try await self.isRefused(.askAboutTheApp) { _ = try await job.open(Self.calculator, file: nil) }
            return refused && self.isRunning(Self.calculator) == calculatorWasOpen
        }
        settings.add(AppGrant(bundleId: app, name: name(of: app)))
        let wasRunning = isRunning(app)
        defer {
            if !wasRunning { NSRunningApplication.runningApplications(withBundleIdentifier: app).forEach { $0.terminate() } }
        }
        var copies: [UUID] = []
        do {
            let opened = try await job.open(app, file: file)
            guard let area = opened.elements.first(where: { $0.role == "AXTextArea" }) else { throw Problem(text: "no text area") }
            try await gateStep("a step that sends something waits for a yes") {
                let sends = MacStep(bundleId: app, kind: .type(Self.writtenText, into: area), consequence: .sends)
                let refused = try await self.isRefused(.askAboutTheStep) { _ = try await job.change(sends) }
                let now = try await job.look(app).elements.first { $0.role == "AXTextArea" }?.value ?? ""
                return refused && !now.contains(Self.writtenText)
            }
            try await gateStep("change the file and save it") {
                guard let area = try await job.look(app).elements.first(where: { $0.role == "AXTextArea" }) else { return false }
                _ = try await job.change(MacStep(bundleId: app, kind: .type(Self.writtenText, into: area), consequence: .none))
                for _ in 0..<Self.saveAttempts {
                    _ = try await job.change(MacStep(bundleId: app, kind: .shortcut(["cmd", "s"]), consequence: .none))
                    if try String(contentsOf: file, encoding: .utf8).contains(Self.writtenText) { return true }
                }
                return false
            }
        } catch {
            _ = await job.finish()
            throw error
        }
        copies = await job.finish()
        try await gateStep("put the file back as it was") {
            guard copies.count == 1 else { return false }
            try kept.putBack(copies[0])
            return try Data(contentsOf: file) == original
        }
    }

    private func gateStep(_ name: String, _ work: () async throws -> Bool) async throws {
        watch.during = "gate: \(name)"
        let clock = ContinuousClock()
        let started = clock.now
        var passed = false
        var note = ""
        do {
            passed = try await work()
        } catch {
            note = String(describing: error)
        }
        report.steps.append(.init(app: "gate", name: name, passed: passed, milliseconds: Int((clock.now - started) / .milliseconds(1)), path: nil, effect: nil, note: note, keysPressedSoFar: watch.pressed, keysArrivedSoFar: watch.arrived))
        watch.notePointer()
    }

    private func isRefused(_ decision: MacStepDecision, _ work: () async throws -> Void) async throws -> Bool {
        do {
            try await work()
            return false
        } catch let problem as MacSoftwareProblem where problem == .refused(decision) {
            return true
        }
    }

    private static func installedApps() -> [URL] {
        ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/System/Library/CoreServices/Applications"].flatMap { folder in
            (try? FileManager.default.contentsOfDirectory(at: URL(fileURLWithPath: folder), includingPropertiesForKeys: nil)) ?? []
        }.filter { $0.pathExtension == "app" }
    }

    private func step(_ driver: MacDriver, _ app: String, _ name: String, _ work: () async throws -> (MacDriverAnswer?, Bool)) async throws {
        watch.during = "\(app): \(name)"
        let clock = ContinuousClock()
        let started = clock.now
        var answer: MacDriverAnswer?
        var passed = false
        var note = ""
        do {
            (answer, passed) = try await work()
            note = String(answer?.text.prefix(400) ?? "")
        } catch let failure as MacDriverFailure {
            if case .ended = failure { throw failure }
            note = String(describing: failure)
        } catch let problem as Problem {
            note = problem.text
        }
        let milliseconds = Int((clock.now - started) / .milliseconds(1))
        report.steps.append(.init(app: app, name: name, passed: passed, milliseconds: milliseconds, path: answer?.path, effect: answer?.effect, note: note, keysPressedSoFar: watch.pressed, keysArrivedSoFar: watch.arrived))
        watch.notePointer()
        measure(driver)
    }

    private func save(_ driver: MacDriver, _ window: MacWindow) async throws -> MacDriverAnswer {
        let during = phase
        phase = .waitingForPause(name(of: Self.textEditor))
        defer { phase = during }
        guard try await MacTypingPause.wait() else { throw Problem(text: "no pause in the typing") }
        let pressed = watch.pressed
        watch.mark("menu")
        let answer = try await driver.call("hotkey", Self.aim(window, nil, ["keys": .array([.string("cmd"), .string("s")])]))
        watch.mark("menu answered")
        report.typing.pressedDuringMenus += watch.pressed - pressed
        return answer
    }

    private func saveUntilWritten(_ driver: MacDriver, _ window: MacWindow, in file: URL) async throws -> (MacDriverAnswer?, Bool) {
        let expected = try await text(driver, window).trimmingCharacters(in: .newlines)
        var answer: MacDriverAnswer?
        for attempt in 1...Self.saveAttempts {
            if attempt > 1 { report.savesPressedAgain += 1 }
            answer = try await save(driver, window)
            if (try? String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .newlines)) == expected { return (answer, true) }
        }
        return (answer, false)
    }

    private func measure(_ driver: MacDriver) {
        guard let memory = ProcessMemory.footprint(of: driver.pid) else { return }
        report.memory.highestSeenBytes = max(report.memory.highestSeenBytes, memory.now)
        report.memory.peakBytes = max(report.memory.peakBytes, memory.peak)
    }

    private func window(_ driver: MacDriver, pid: Int, titled title: String?) async throws -> MacWindow? {
        for _ in 0..<Self.windowChecks {
            for window in try await driver.call("list_windows", ["pid": .number(Double(pid))]).windows where window.frame.height > Self.smallestWindow {
                guard let title else { return window }
                let answer = try await driver.call("get_window_state", Self.aim(window, nil, ["tree_format": .string("elements"), "include_screenshot": .bool(false), "max_elements": .number(1)]))
                if answer.windowTitle?.contains(title) == true { return window }
            }
            try await Task.sleep(for: Self.checkPause)
        }
        return nil
    }

    private func elements(_ driver: MacDriver, _ window: MacWindow) async throws -> [MacElement] {
        let answer = try await driver.call("get_window_state", Self.aim(window, nil, ["tree_format": .string("elements"), "include_screenshot": .bool(false)]))
        guard !answer.failed else { throw Problem(text: "could not read the window: \(answer.text.prefix(200))") }
        report.elements[watch.during] = answer.elements.map { "\($0.role) \($0.identifier ?? "") \($0.label ?? "") = \($0.value ?? "")" }
        return answer.elements
    }

    private func textArea(_ driver: MacDriver, _ window: MacWindow) async throws -> String {
        guard let token = try await elements(driver, window).first(where: { $0.role == "AXTextArea" })?.token else { throw Problem(text: "no text area") }
        return token
    }

    private func text(_ driver: MacDriver, _ window: MacWindow) async throws -> String {
        try await elements(driver, window).first { $0.role == "AXTextArea" }?.value ?? ""
    }

    private func button(_ driver: MacDriver, _ window: MacWindow, _ digit: String) async throws -> MacElement? {
        Self.button(in: try await elements(driver, window), digit)
    }

    private static func button(in elements: [MacElement], _ digit: String) -> MacElement? {
        elements.first { $0.role == "AXButton" && ($0.identifier == digitNames[digit] || $0.label == digit) }
    }

    private func shows(_ driver: MacDriver, _ window: MacWindow, _ digits: String) async throws -> Bool {
        let answer = try await driver.call("get_window_state", Self.aim(window, nil, ["tree_format": .string("markdown"), "include_screenshot": .bool(false)]))
        let tree = answer.details["tree_markdown"]?.string ?? answer.text
        report.elements[watch.during + ", afterwards"] = tree.components(separatedBy: "\n")
        return tree.contains(digits)
    }

    private static func aim(_ window: MacWindow, _ element: String?, _ more: JSONObject = [:]) -> JSONObject {
        var arguments = more
        arguments["pid"] = .number(Double(window.pid))
        arguments["window_id"] = .number(Double(window.id))
        if let element { arguments["element_token"] = .string(element) }
        return arguments
    }

    private func isRunning(_ app: String) -> Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: app).isEmpty
    }

    private func name(of app: String) -> String {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app) else { return app }
        return FileManager.default.displayName(atPath: url.path)
    }
}
#endif
