import Foundation
import Testing
@testable import HimawariCore

@Suite struct MacSoftwareGateTests {
    static let editor = "com.example.editor"
    static let ordinary = MacAppRegistration(bundleId: editor, kind: .ordinary)
    static let granted = MacAccessSettings(apps: [AppGrant(bundleId: editor, name: "Editor")])

    static func element(_ fields: String) throws -> MacElement {
        try #require(MacElement(try JSONDecoder().decode(DeviceActionValue.self, from: Data(fields.utf8))))
    }

    static func step(_ kind: MacStepKind, _ consequence: MacConsequence = .none) -> MacStep {
        MacStep(bundleId: editor, kind: kind, consequence: consequence)
    }

    @Test func anAppTheOwnerNeverAllowedIsNotEvenOpenedOrRead() {
        var gate = MacSoftwareGate()
        for kind in [MacStepKind.open(file: nil), .look, .shortcut(["cmd", "s"])] {
            #expect(gate.decide(Self.step(kind), settings: MacAccessSettings(), registration: Self.ordinary) == .askAboutTheApp)
        }
        #expect(gate.decide(Self.step(.look), settings: Self.granted, registration: Self.ordinary) == .allowed)
    }

    @Test func onlyThisTimeEndsWithTheJobAndRemovingAnAppStopsTheNextStep() {
        var first = MacSoftwareGate()
        first.allowForThisJob(Self.editor)
        #expect(first.decide(Self.step(.look), settings: MacAccessSettings(), registration: Self.ordinary) == .allowed)
        var second = MacSoftwareGate()
        #expect(second.decide(Self.step(.look), settings: MacAccessSettings(), registration: Self.ordinary) == .askAboutTheApp)
        #expect(second.decide(Self.step(.look), settings: Self.granted, registration: Self.ordinary) == .allowed)
        #expect(second.decide(Self.step(.look), settings: MacAccessSettings(), registration: Self.ordinary) == .askAboutTheApp)
    }

    @Test func passwordAppsAreNeverTouchedAndTerminalsAreOnlyRead() throws {
        var gate = MacSoftwareGate()
        gate.allowForThisJob(Self.editor)
        let passwords = MacAppRegistration(bundleId: Self.editor, kind: .passwords)
        let terminal = MacAppRegistration(bundleId: Self.editor, kind: .terminal)
        let box = try Self.element(#"{"role":"AXTextArea"}"#)
        #expect(gate.decide(Self.step(.look), settings: Self.granted, registration: passwords) == .passwordApp)
        #expect(gate.decide(Self.step(.open(file: nil)), settings: Self.granted, registration: passwords) == .passwordApp)
        #expect(gate.decide(Self.step(.look), settings: Self.granted, registration: terminal) == .allowed)
        for kind in [MacStepKind.type("ls", into: box), .click(box), .shortcut(["cmd", "v"])] {
            #expect(gate.decide(Self.step(kind), settings: Self.granted, registration: terminal) == .terminalOnlyReads)
        }
    }

    @Test func aPasswordFieldIsNeitherReadNorFilled() throws {
        var gate = MacSoftwareGate()
        for fields in [#"{"role":"AXTextField","subrole":"AXSecureTextField","value":"hunter2"}"#, #"{"role":"AXSecureTextField","value":"hunter2"}"#] {
            let field = try Self.element(fields)
            #expect(field.value == nil)
            #expect(gate.decide(Self.step(.type("hunter2", into: field)), settings: Self.granted, registration: Self.ordinary) == .passwordField)
        }
        let search = try Self.element(#"{"role":"AXTextField","subrole":"AXSearchField","value":"cats"}"#)
        #expect(search.value == "cats")
        #expect(gate.decide(Self.step(.type("dogs", into: search)), settings: Self.granted, registration: Self.ordinary) == .allowed)
    }

    @Test(arguments: [MacConsequence.spends, .sends, .deletes, .unsure])
    func aStepWithAConsequenceIsAskedAboutEveryTime(_ consequence: MacConsequence) throws {
        var gate = MacSoftwareGate()
        let seen = try Self.element(#"{"role":"AXButton","label":"Send","element_token":"s1:3"}"#)
        let later = try Self.element(#"{"role":"AXButton","label":"Send","element_token":"s9:4"}"#)
        let other = try Self.element(#"{"role":"AXButton","label":"Send to all","element_token":"s9:5"}"#)
        #expect(gate.decide(Self.step(.click(seen), consequence), settings: Self.granted, registration: Self.ordinary) == .askAboutTheStep)
        gate.approveOnce(Self.step(.click(seen), consequence))
        #expect(gate.decide(Self.step(.click(other), consequence), settings: Self.granted, registration: Self.ordinary) == .askAboutTheStep)
        #expect(gate.decide(Self.step(.click(later), consequence), settings: Self.granted, registration: Self.ordinary) == .allowed)
        #expect(gate.decide(Self.step(.click(later), consequence), settings: Self.granted, registration: Self.ordinary) == .askAboutTheStep)
    }

    @Test func anApprovalForOneTextDoesNotCoverAnother() throws {
        var gate = MacSoftwareGate()
        let box = try Self.element(#"{"role":"AXTextField","label":"Message"}"#)
        gate.approveOnce(Self.step(.type("hello", into: box), .sends))
        #expect(gate.decide(Self.step(.type("bye", into: box), .sends), settings: Self.granted, registration: Self.ordinary) == .askAboutTheStep)
    }

    @Test func anApprovalThatWasNotUsedIsNotLeftForLater() throws {
        var gate = MacSoftwareGate()
        let button = try Self.element(#"{"role":"AXButton","label":"Send"}"#)
        gate.approveOnce(Self.step(.click(button), .sends))
        gate.forgetApprovals()
        #expect(gate.decide(Self.step(.click(button), .sends), settings: Self.granted, registration: Self.ordinary) == .askAboutTheStep)
    }

    @Test func himawariNeverUsesItsOwnAppOrTheSystemSettings() {
        var gate = MacSoftwareGate(himawari: Self.editor)
        gate.allowForThisJob(Self.editor)
        #expect(gate.decide(Self.step(.look), settings: Self.granted, registration: Self.ordinary) == .himawariItself)
        var other = MacSoftwareGate(himawari: "com.example.himawari")
        #expect(other.decide(Self.step(.look), settings: Self.granted, registration: Self.ordinary) == .allowed)
        #expect(other.decide(Self.step(.look), settings: Self.granted, registration: MacAppRegistration(bundleId: Self.editor, kind: .systemSettings)) == .systemSettings)
    }

    @Test func anAppThatIsNotThereOrIsAnotherOneIsRefused() {
        var gate = MacSoftwareGate()
        #expect(gate.decide(Self.step(.look), settings: Self.granted, registration: nil) == .notInstalled)
        #expect(gate.decide(Self.step(.look), settings: Self.granted, registration: MacAppRegistration(bundleId: "com.example.other", kind: .ordinary)) == .notInstalled)
    }
}

@Suite struct MacAppRegistrationTests {
    static func app(_ information: [String: Any], extension embedded: (folder: String, information: [String: Any])? = nil) throws -> URL {
        let app = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).app")
        try write(information, to: app)
        if let embedded { try write(embedded.information, to: app.appendingPathComponent("Contents/\(embedded.folder)/fill.appex")) }
        return app
    }

    static func write(_ information: [String: Any], to bundle: URL) throws {
        let contents = bundle.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: information, format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))
    }

    static func kind(_ app: URL) throws -> MacAppKind {
        defer { try? FileManager.default.removeItem(at: app) }
        return try #require(MacAppRegistration(app: app)).kind
    }

    @Test func anAppThatOffersToFillPasswordsForTheSystemKeepsPasswords() throws {
        let point = MacAppRegistration.passwordExtensionPoint
        let app: [String: Any] = ["CFBundleIdentifier": "a", "LSApplicationCategoryType": "public.app-category.productivity"]
        #expect(try Self.kind(Self.app(app, extension: ("PlugIns", ["NSExtension": ["NSExtensionPointIdentifier": point]]))) == .passwords)
        #expect(try Self.kind(Self.app(app, extension: ("Extensions", ["EXAppExtensionAttributes": ["EXExtensionPointIdentifier": point]]))) == .passwords)
        #expect(try Self.kind(Self.app(app, extension: ("PlugIns", ["NSExtension": ["NSExtensionPointIdentifier": "com.apple.widgetkit-extension"]]))) == .ordinary)
    }

    @Test func anAppThatTakesInPasswordsCodesOrKeychainsKeepsPasswords() throws {
        let links: (String) -> [String: Any] = { ["CFBundleIdentifier": "a", "CFBundleURLTypes": [["CFBundleURLSchemes": [$0, "apple-\($0)"]]]] }
        let activities: (String) -> [String: Any] = { ["CFBundleIdentifier": "a", "NSUserActivityTypes": [$0]] }
        let types: (String) -> [String: Any] = { ["CFBundleIdentifier": "a", "CFBundleDocumentTypes": [["CFBundleTypeRole": "Editor", "LSItemContentTypes": [$0]]]] }
        #expect(try Self.kind(Self.app(links("otpauth"))) == .passwords)
        #expect(try Self.kind(Self.app(activities("ASCredentialExchangeActivity"))) == .passwords)
        #expect(try Self.kind(Self.app(activities("NSUserActivityTypeBrowsingWeb"))) == .ordinary)
        #expect(try Self.kind(Self.app(types("com.apple.keychain"))) == .passwords)
        #expect(try Self.kind(Self.app(types("public.plain-text"))) == .ordinary)
    }

    #if os(macOS)
    @Test(arguments: [
        ("/System/Applications/Passwords.app", MacAppKind.passwords),
        ("/System/Library/CoreServices/Applications/Keychain Access.app", .passwords),
        ("/System/Applications/Utilities/Terminal.app", .terminal),
        ("/System/Applications/System Settings.app", .systemSettings),
        ("/System/Applications/TextEdit.app", .ordinary),
        ("/System/Applications/Calculator.app", .ordinary),
    ])
    func theAppsThatComeWithTheMacAreRecognised(_ path: String, _ kind: MacAppKind) throws {
        #expect(try #require(MacAppRegistration(app: URL(fileURLWithPath: path))).kind == kind)
    }
    #endif

    @Test func anAppThatRunsCommandFilesIsATerminal() throws {
        let types: (String) -> [String: Any] = { ["CFBundleIdentifier": "a", "CFBundleDocumentTypes": [["CFBundleTypeRole": "Editor"], ["CFBundleTypeRole": $0]]] }
        #expect(try Self.kind(Self.app(types("Shell"))) == .terminal)
        #expect(try Self.kind(Self.app(types("Viewer"))) == .ordinary)
    }

    @Test func theAppThatOpensLinksToSystemSettingsIsTheSystemSettings() throws {
        let links: (String) -> [String: Any] = { ["CFBundleIdentifier": "a", "CFBundleURLTypes": [["CFBundleURLSchemes": [$0]]]] }
        #expect(try Self.kind(Self.app(links("x-apple.systempreferences"))) == .systemSettings)
        #expect(try Self.kind(Self.app(links("mailto"))) == .ordinary)
    }

    @Test func aFolderThatIsNoAppHasNoRegistration() {
        #expect(MacAppRegistration(app: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)) == nil)
    }
}
