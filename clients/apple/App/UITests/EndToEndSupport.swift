import Foundation
import XCTest

struct EndToEndBackend: Sendable {
    let control: URL

    static func fromEnvironment() throws -> EndToEndBackend {
        let environment = ProcessInfo.processInfo.environment
        guard let raw = environment["HIMAWARI_E2E_CONTROL"], let control = URL(string: raw) else {
            throw XCTSkip("HIMAWARI_E2E_CONTROL is not set; run clients/apple/scripts/e2e.sh to start the end-to-end backend")
        }
        return EndToEndBackend(control: control)
    }

    struct Answers: Decodable, Sendable {
        let opening: String
        let ending: String
        let longRequest: String
        let longAnswerLines: Int
        let stopRequest: String
        let toolRequest: String
        let toolActivity: String
        let splitRequest: String
        let splitActivity: String
        let splitTitle: String
        let approvalRequest: String
        let sent: String
        let notSent: String
        let fileRequest: String
        let fileBody: String
        let drawRequest: String
        let drawnCaption: String
        let browseRequest: String
        let browseActivity: String
        let handOverRequest: String
        let handedBack: String
        let handOverLeft: String
        let cartRequest: String
        let cartTitle: String
        let cartHost: String
        let cartCleared: String
        let bookingParty: String
        let bookingDay: String
        let bookingQuestion: String
        let signedInHost: String
        let appSignInRequest: String
        let signedInFromApp: String
        let searchRequest: String
        let searchWord: String
        let searchDone: String
        let bookRequest: String
        let bookCard: String
        let bookAlso: String
        let booked: String
        let notBooked: String
        let submitBooking: String
        let keepBooking: String
        let payRequest: String
        let payConfirm: String
        let payDecline: String
        let paid: String
        let notPaid: String
        let paidEntry: String
        let shopName: String
        let shopTotal: String
        let signUpRequest: String
        let signUpCard: String
        let signUpLeft: String
        let signUpHost: String
        let signedUp: String
        let fillRequest: String
        let filled: String
        let notFilled: String
        let refusingRequest: String
        let refusingSite: String
        let macAway: String
        let macWaits: String
        let macBack: String
        let macNotUsed: String
        let seatsFound: String
        let nothingShown: String
        let accessAddRequest: String
        let accessReadRequest: String
        let accessFolderRequest: String
        let accessWaits: String
        let accessAdded: String
        let accessNotAdded: String
        let accessRead: String
        let accessNotRead: String
        let accessLooked: String
    }

    struct Login: Decodable, Sendable {
        let username: String
        let password: String
    }

    struct SignUps: Decodable, Sendable {
        struct Joined: Decodable, Sendable {
            let email: String
            let password: String
        }

        let joined: [Joined]
        let confirmed: [String]
        let codes: [String]
    }

    struct Approval: Decodable, Sendable {
        let id: String
        let runId: String
        let status: String
        let byRule: Bool
    }

    struct StoredMessage: Decodable, Sendable {
        let role: String
        let status: String
        let text: String
    }

    func serverOrigin() async throws -> String {
        struct Server: Decodable { let origin: String }
        let server: Server = try await call("GET", "server")
        return server.origin
    }

    func setupCode() async throws -> String {
        struct Code: Decodable { let code: String }
        let code: Code = try await call("POST", "setup-code")
        return code.code
    }

    func answers() async throws -> Answers {
        try await call("GET", "answers")
    }

    func appSignInLogin() async throws -> Login {
        try await call("GET", "app-sign-in")
    }

    func messages() async throws -> [StoredMessage] {
        struct Listed: Decodable { let messages: [StoredMessage] }
        let listed: Listed = try await call("GET", "messages")
        return listed.messages
    }

    func fileLimit() async throws -> Int {
        struct Limit: Decodable { let bytes: Int }
        let limit: Limit = try await call("GET", "file-limit")
        return limit.bytes
    }

    func seedMainThread(messages count: Int) async throws -> Int {
        struct Seeded: Decodable { let messages: Int }
        var components = URLComponents(url: control.appendingPathComponent("seed"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "count", value: String(count))]
        var request = URLRequest(url: components.url!)
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            throw URLError(.badServerResponse)
        }
        return try JSONDecoder().decode(Seeded.self, from: data).messages
    }

    func seedEarlierConversation(_ lines: [String], daysAgo: Int) async throws -> Int {
        struct Indexed: Decodable { let indexed: Int }
        var request = URLRequest(url: control.appendingPathComponent("earlier"))
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.httpBody = try JSONSerialization.data(withJSONObject: ["lines": lines, "daysAgo": daysAgo])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            throw URLError(.badServerResponse)
        }
        return try JSONDecoder().decode(Indexed.self, from: data).indexed
    }

    func remember(upTo count: Int) async throws -> Int {
        struct Kept: Decodable { let memories: Int }
        let kept: Kept = try await call("POST", "memories", query: [URLQueryItem(name: "upTo", value: String(count))], timeout: 120)
        return kept.memories
    }

    func attachedEarlierConversations() async throws -> [String] {
        struct Attached: Decodable { let texts: [String] }
        let attached: Attached = try await call("GET", "attached")
        return attached.texts
    }

    func approvals() async throws -> [Approval] {
        struct Listed: Decodable { let approvals: [Approval] }
        let listed: Listed = try await call("GET", "approvals")
        return listed.approvals
    }

    func signUps() async throws -> SignUps {
        try await call("GET", "sign-ups")
    }

    func orders() async throws -> [String] {
        struct Placed: Decodable { let orders: [String] }
        let placed: Placed = try await call("GET", "orders")
        return placed.orders
    }

    func startBackgroundRound(saying text: String) async throws {
        struct Started: Decodable { let started: Bool }
        let _: Started = try await call("POST", "background", query: [URLQueryItem(name: "text", value: text)])
    }

    struct BackgroundRound: Decodable {
        let state: String
        let error: String?
        let yields: Int
        let busy: [String]
        let elapsedMs: Int
        let deliveringMs: Int?
    }

    func backgroundRound(saying text: String) async throws -> BackgroundRound {
        try await call("GET", "background", query: [URLQueryItem(name: "text", value: text)])
    }

    func renameOwnerOnAnotherDevice(to name: String) async throws {
        struct Saved: Decodable { let name: String? }
        let saved: Saved = try await call("POST", "owner-name", query: [URLQueryItem(name: "name", value: name)])
        guard saved.name == name else { throw URLError(.cannotParseResponse) }
    }

    func chosenLook() async throws -> String? {
        struct Chosen: Decodable { let look: String? }
        let chosen: Chosen = try await call("GET", "look")
        return chosen.look
    }

    struct Notice: Decodable, Sendable {
        let body: String
        let push: String
    }

    func systemNotice() async throws -> Notice {
        try await call("POST", "notice")
    }

    struct Outage: Decodable {
        let downTitle: String
        let upTitle: String
        let changes: String
    }

    func serverOutage() async throws -> Outage {
        try await call("POST", "outage")
    }

    func goOffline() async throws {
        struct State: Decodable { let online: Bool }
        let _: State = try await call("POST", "offline")
    }

    func goOnline() async throws {
        struct State: Decodable { let online: Bool }
        let _: State = try await call("POST", "online")
    }

    func prepareCall() async throws -> String {
        struct Prepared: Decodable { let folder: String }
        let prepared: Prepared = try await call("POST", "call/prepare", timeout: 400)
        return prepared.folder
    }

    enum Shown: String, Sendable {
        case camera
        case screen
    }

    func show(_ picture: String, on shown: Shown) async throws -> String {
        struct Staged: Decodable { let says: String }
        let staged: Staged = try await call(
            "POST", "call/show",
            query: [URLQueryItem(name: "where", value: shown.rawValue), URLQueryItem(name: "picture", value: picture)]
        )
        return staged.says
    }

    func say(_ question: String, answer: String = "short") async throws {
        struct Said: Decodable { let said: Bool }
        let _: Said = try await call(
            "POST", "call/say",
            query: [URLQueryItem(name: "question", value: question), URLQueryItem(name: "answer", value: answer)]
        )
    }

    struct CallReport: Decodable, Sendable {
        let cutIns: Int
        let phoneSpokeSeconds: Double
    }

    struct CallCondition: Decodable, Sendable {
        let microphone: String
    }

    func toldByCalls() async throws -> (reports: [CallReport], conditions: [CallCondition]) {
        struct Told: Decodable {
            let reports: [CallReport]
            let conditions: [CallCondition]
        }
        let told: Told = try await call("GET", "call")
        return (told.reports, told.conditions)
    }

    func wearHeadset(_ worn: Bool) async throws {
        struct Worn: Decodable { let headset: Bool }
        let _: Worn = try await call("POST", "call/wear", query: [URLQueryItem(name: "headset", value: String(worn))])
    }

    func standbyFacts() async throws -> [String] {
        struct Told: Decodable {
            struct Fact: Decodable { let what: String }
            let standby: [Fact]
        }
        let told: Told = try await call("GET", "call")
        return told.standby.map(\.what)
    }

    func connectMac() async throws {
        struct State: Decodable { let connected: Bool }
        let _: State = try await call("POST", "mac-chrome/connect", timeout: 60)
    }

    func disconnectMac() async throws {
        struct State: Decodable { let connected: Bool }
        let _: State = try await call("POST", "mac-chrome/disconnect", timeout: 60)
    }

    func firstCharacterArrival(of text: String) async throws -> Date {
        struct Arrival: Decodable { let at: Double }
        let arrival: Arrival = try await call(
            "GET", "arrival",
            query: [URLQueryItem(name: "text", value: text), URLQueryItem(name: "edge", value: "start")]
        )
        return Date(timeIntervalSince1970: arrival.at / 1000)
    }

    private func call<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [], timeout: TimeInterval = 20) async throws -> T {
        var components = URLComponents(url: control.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.timeoutInterval = timeout
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            throw URLError(.badServerResponse)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

enum AppStrings {
    private static let appleRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()

    static let language = "zh-Hans"

    private static let table: [String: String] = {
        let sources = appleRoot.appendingPathComponent("Sources")
        var merged: [String: String] = [:]
        let modules = (try? FileManager.default.contentsOfDirectory(atPath: sources.path)) ?? []
        for module in modules.sorted() {
            let file = sources
                .appendingPathComponent(module)
                .appendingPathComponent("Resources/\(language).lproj/Localizable.strings")
            guard let strings = NSDictionary(contentsOf: file) as? [String: String] else { continue }
            merged.merge(strings) { first, _ in first }
        }
        return merged
    }()

    private static let manageTable: [String: String] = {
        let module = appleRoot.appendingPathComponent("Sources/HimawariManage")
        guard let pattern = try? NSRegularExpression(pattern: #"static var ([A-Za-z]+): String \{\s*text\(\s*"([^"\\]+)""#),
              let enumerator = FileManager.default.enumerator(at: module, includingPropertiesForKeys: nil)
        else { return [:] }
        let files = enumerator.compactMap { $0 as? URL }
            .filter { $0.pathExtension == "swift" }
            .sorted { ($0.lastPathComponent == "ManageStrings.swift" ? 0 : 1, $0.path) < ($1.lastPathComponent == "ManageStrings.swift" ? 0 : 1, $1.path) }
        var found: [String: String] = [:]
        for file in files {
            guard let source = try? String(contentsOf: file, encoding: .utf8) else { continue }
            for match in pattern.matches(in: source, range: NSRange(source.startIndex..., in: source)) {
                guard let name = Range(match.range(at: 1), in: source), let value = Range(match.range(at: 2), in: source) else { continue }
                found[String(source[name])] = found[String(source[name])] ?? String(source[value])
            }
        }
        return found
    }()

    static func manage(_ name: String, file: StaticString = #filePath, line: UInt = #line) -> String {
        guard let value = manageTable[name] else {
            XCTFail("no \(language) string named \(name) in Sources/HimawariManage", file: file, line: line)
            return name
        }
        return value
    }

    static func text(_ key: String, file: StaticString = #filePath, line: UInt = #line) -> String {
        guard let value = table[key] else {
            XCTFail("no \(language) string for \(key) under Sources/*/Resources", file: file, line: line)
            return key
        }
        return value
    }
}

extension XCUIElementSnapshot {
    var area: CGRect { self.frame }
}

extension XCUIApplication {
    static func himawari(passkeyOrigin: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(\(AppStrings.language))", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["HIMAWARI_VIRTUAL_PASSKEY_ORIGIN"] = passkeyOrigin
        app.launchEnvironment["HIMAWARI_E2E_TIMING"] = "1"
        return app
    }

    func timingProbeValue() -> String? {
        var value: String?
        _ = waitFor(20) {
            let probe = descendants(matching: .any).matching(identifier: "e2e.timing").firstMatch
            guard probe.exists, let text = probe.value as? String, !text.isEmpty else { return false }
            value = text
            return true
        }
        return value
    }

    func networkArrivals() -> [(at: Date, end: Int)] {
        let probe = descendants(matching: .any).matching(identifier: "e2e.network").firstMatch
        guard probe.exists, let value = probe.value as? String else { return [] }
        var arrivals: [(at: Date, end: Int)] = []
        for line in value.split(separator: "\n") {
            let parts = line.split(separator: "|").map(String.init)
            guard parts.count == 4, let ms = Double(parts[0]), let offset = Int(parts[1]), let count = Int(parts[2]) else { continue }
            arrivals.append((Date(timeIntervalSince1970: ms / 1000), offset + count))
        }
        return arrivals
    }

    func shownSteps(containing text: String) -> [(at: Date, length: Int)] {
        guard let value = timingProbeValue() else { return [] }
        var steps: [(at: Date, length: Int)] = []
        for line in value.split(separator: "\n") {
            let parts = line.split(separator: "|", maxSplits: 2).map(String.init)
            guard parts.count == 3, let ms = Double(parts[0]), let length = Int(parts[1]),
                  let data = Data(base64Encoded: parts[2]), String(decoding: data, as: UTF8.self).contains(text) else { continue }
            steps.append((Date(timeIntervalSince1970: ms / 1000), length))
        }
        return steps
    }

    func firstShown(startingWith text: String) -> Date? {
        guard let value = timingProbeValue() else { return nil }
        for line in value.split(separator: "\n") {
            let parts = line.split(separator: "|", maxSplits: 2).map(String.init)
            guard parts.count == 3, let ms = Double(parts[0]), let data = Data(base64Encoded: parts[2]) else { continue }
            let shown = String(decoding: data, as: UTF8.self)
            if !shown.isEmpty, text.hasPrefix(shown) || shown.hasPrefix(text) {
                return Date(timeIntervalSince1970: ms / 1000)
            }
        }
        return nil
    }

    var composer: XCUIElement {
        descendants(matching: .any)["chat.input"].firstMatch
    }

    func discardUnsentMessage() {
        let removeLabel = AppStrings.text("attach.remove").replacingOccurrences(of: "%@", with: "*")
        let removeFile = buttons.matching(NSPredicate(format: "label LIKE %@", removeLabel)).firstMatch
        for _ in 0..<10 where removeFile.exists && removeFile.isHittable { removeFile.tap() }
        for _ in 0..<3 where sendButton.exists {
            composer.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
            composer.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: (composer.value as? String ?? "").count))
            _ = waitFor(5) { !self.sendButton.exists }
        }
    }

    var sendButton: XCUIElement {
        buttons["chat.send"].firstMatch
    }

    func openAllTasks() {
        let door = buttons["chat.tasks"].firstMatch
        if keyboards.firstMatch.exists {
            let window = windows.firstMatch
            window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
        }
        XCTAssertTrue(door.waitForExistence(timeout: 10), "the chat has no tasks button")
        door.tap()
        let past = collectionViews.buttons["tasks.past"].firstMatch
        XCTAssertTrue(past.waitForExistence(timeout: 10), "the tasks page has no door to what was done before")
        past.tap()
    }

    var himawariPageList: XCUIElement {
        collectionViews.containing(NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("settingsTitle"))).firstMatch
    }

    func shows(_ element: XCUIElement) -> Bool {
        guard let frame = try? element.snapshot().frame else { return false }
        return !frame.isEmpty && frame.minY >= 0 && self.frame.contains(frame)
    }

    func texts(containing text: String) -> XCUIElementQuery {
        descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text))
    }

    func waitFor(_ timeout: TimeInterval, poll: TimeInterval = 0.2, _ condition: () -> Bool) -> Bool {
        let started = Date()
        var budget = WaitBudget(timeout: timeout)
        var evaluations = 0
        var slowest: TimeInterval = 0
        func evaluate() -> Bool {
            let begun = Date()
            let result = condition()
            let took = Date().timeIntervalSince(begun)
            evaluations += 1
            slowest = max(slowest, took)
            if budget.excludeIfStalled(took) {
                print("UI_QUERY_SLOW seconds=\(Int(took)) after=\(Int(begun.timeIntervalSince(started)))s timeout=\(Int(timeout))s at=\(Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(begun))")
            }
            return result
        }
        while Date().timeIntervalSince(started) < budget.allowed {
            if evaluate() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(poll))
        }
        if evaluate() { return true }
        print("UI_WAIT_TIMEOUT timeout=\(Int(timeout))s stalled_seconds_excluded=\(Int(budget.excluded)) evaluations=\(evaluations) slowest=\(Int(slowest * 1000))ms elapsed=\(Int(Date().timeIntervalSince(started)))s")
        return false
    }
}

enum SystemAlerts {
    static func button(_ labels: [String]) -> XCUIElement {
        XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons
            .matching(NSPredicate(format: "label IN %@", labels)).firstMatch
    }

    static func allow(within timeout: TimeInterval) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let alert = springboard.alerts.firstMatch
        guard alert.waitForExistence(timeout: timeout) else { return }
        for _ in 0..<3 {
            guard alert.exists, let allow = alert.buttons.allElementsBoundByIndex.last else { return }
            allow.tap()
            _ = alert.waitForExistence(timeout: 2)
        }
    }
}

extension XCTestCase {
    func attachScreenshot(_ name: String, app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

@MainActor
extension XCUIApplication {
    func signInIfNeeded(backend: EndToEndBackend, origin: String) async throws {
        let server = buttons[AppStrings.text("signIn.server.title")].firstMatch
        let ready = waitFor(90) { composer.exists || server.exists }
        XCTAssertTrue(ready, "the app showed neither the chat nor the welcome page")
        if composer.exists { return }
        server.tap()
        let address = textFields[AppStrings.text("signIn.server.title")].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10), "the server sheet has no address field")
        putCursor(in: address)
        let typed = (address.value as? String) ?? ""
        address.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: typed.count + 8))
        address.typeText(origin)
        let sheet = navigationBars[AppStrings.text("signIn.server.title")].firstMatch
        sheet.buttons[AppStrings.text("signIn.done")].firstMatch.tap()
        let firstTime = buttons[AppStrings.text("signIn.firstTime")].firstMatch
        XCTAssertTrue(waitFor(20) { !sheet.exists && firstTime.isHittable }, "the server sheet did not accept the test server")
        firstTime.tap()
        let field = textFields[AppStrings.text("signIn.code.title")].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the setup code page has no code field")
        let code = try await backend.setupCode()
        putCursor(in: field)
        field.typeText(code)
        let next = navigationBars[AppStrings.text("signIn.code.title")].buttons[AppStrings.text("signIn.code.continue")].firstMatch
        XCTAssertTrue(waitFor(10) { next.isEnabled }, "continue stayed grey after typing the setup code")
        next.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 60), "signing in with the setup code and a passkey did not reach the chat")
        let first = buttons["look.first.done"].firstMatch
        guard first.waitForExistence(timeout: 10) else { return }
        first.tap()
        XCTAssertTrue(first.waitForNonExistence(timeout: 20), "keeping the sunflower did not close the first look page")
    }

    private func putCursor(in field: XCUIElement) {
        let ready = { (field.value(forKey: "hasKeyboardFocus") as? Bool) == true }
        for _ in 0 ..< 3 where !ready() {
            field.tap()
            if waitFor(5, ready) { return }
        }
        XCTAssertTrue(ready(), "tapping \(field) never put the cursor in it")
    }
}
