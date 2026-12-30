#if os(macOS) || os(Linux)
import Foundation

public enum MacAppKind: String, Sendable, Equatable, Codable {
    case ordinary
    case terminal
    case passwords
    case systemSettings
}

public struct MacAppRegistration: Sendable, Equatable {
    static let passwordExtensionPoint = "com.apple.authentication-services-credential-provider-ui"
    static let passwordExchangeActivity = "ASCredentialExchangeActivity"
    static let verificationCodeScheme = "otpauth"
    static let keychainType = "com.apple.keychain"
    static let settingsScheme = "x-apple.systempreferences"
    static let shellRole = "Shell"
    static let extensionFolders = ["Contents/PlugIns", "Contents/Extensions"]

    public let bundleId: String
    public let kind: MacAppKind

    public init(bundleId: String, kind: MacAppKind) {
        self.bundleId = bundleId
        self.kind = kind
    }

    public init?(app: URL) {
        guard let information = Self.information(of: app), let bundleId = information["CFBundleIdentifier"] as? String else { return nil }
        self.bundleId = bundleId
        if Self.extensions(of: app).contains(where: Self.fillsPasswords) || Self.keepsPasswords(information) {
            kind = .passwords
        } else if Self.opens(Self.settingsScheme, information) {
            kind = .systemSettings
        } else if Self.runsCommands(information) {
            kind = .terminal
        } else {
            kind = .ordinary
        }
    }

    private static func information(of bundle: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: bundle.appendingPathComponent("Contents/Info.plist")) else { return nil }
        return (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any]
    }

    private static func extensions(of app: URL) -> [URL] {
        extensionFolders.flatMap { folder in
            (try? FileManager.default.contentsOfDirectory(at: app.appendingPathComponent(folder), includingPropertiesForKeys: nil)) ?? []
        }
    }

    private static func fillsPasswords(_ bundle: URL) -> Bool {
        guard let information = information(of: bundle) else { return false }
        let old = information["NSExtension"] as? [String: Any]
        let new = information["EXAppExtensionAttributes"] as? [String: Any]
        return old?["NSExtensionPointIdentifier"] as? String == passwordExtensionPoint || new?["EXExtensionPointIdentifier"] as? String == passwordExtensionPoint
    }

    private static func keepsPasswords(_ information: [String: Any]) -> Bool {
        let activities = information["NSUserActivityTypes"] as? [String] ?? []
        return activities.contains(passwordExchangeActivity)
            || opens(verificationCodeScheme, information)
            || documentTypes(information).contains { ($0["LSItemContentTypes"] as? [String] ?? []).contains(keychainType) }
    }

    private static func opens(_ scheme: String, _ information: [String: Any]) -> Bool {
        let links = information["CFBundleURLTypes"] as? [[String: Any]] ?? []
        return links.contains { ($0["CFBundleURLSchemes"] as? [String] ?? []).contains(scheme) }
    }

    private static func documentTypes(_ information: [String: Any]) -> [[String: Any]] {
        information["CFBundleDocumentTypes"] as? [[String: Any]] ?? []
    }

    private static func runsCommands(_ information: [String: Any]) -> Bool {
        documentTypes(information).contains { $0["CFBundleTypeRole"] as? String == shellRole }
    }
}
#endif
