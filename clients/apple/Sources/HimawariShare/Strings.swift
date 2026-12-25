import Foundation
import HimawariCore

enum L {
    nonisolated(unsafe) static var bundle: Bundle = HandoverLanguage.runsInAnExtension ? HandoverLanguage.bundle(for: HandoverLanguage.remembered()) : .module

    static func text(_ key: String) -> String {
        bundle.localizedString(forKey: key, value: nil, table: nil)
    }

    static func format(_ key: String, _ arguments: CVarArg...) -> String {
        String(format: text(key), locale: Locale(identifier: bundle.preferredLocalizations.first ?? "zh-Hans"), arguments: arguments)
    }
}

public enum HandoverLanguage {
    static let name = "handover-app-language"

    public static func remember(in store: LocalStore) {
        guard let language = Bundle.module.preferredLocalizations.first,
              store.read(name).flatMap({ String(data: $0, encoding: .utf8) }) != language else { return }
        try? store.write(name, Data(language.utf8))
    }

    static var runsInAnExtension: Bool { Bundle.main.bundleURL.pathExtension == "appex" }

    static func remembered(in store: LocalStore? = try? SharedVault(bundle: .main).handoverStore()) -> String? {
        store?.read(name).flatMap { String(data: $0, encoding: .utf8) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    static func bundle(for language: String?) -> Bundle {
        guard let language,
              let path = Bundle.module.path(forResource: language, ofType: "lproj"),
              let bundle = Bundle(path: path) else { return .module }
        return bundle
    }

    #if DEBUG
    public static func adopt(from store: LocalStore) {
        L.bundle = bundle(for: remembered(in: store))
    }

    public static func write(_ language: String, to store: LocalStore) {
        try? store.write(name, Data(language.utf8))
    }
    #endif
}

public enum HandoverLink {
    public static let scheme = "himawari"
    public static let host = "handover"

    public static func url(_ entry: HandoverEntry) -> URL {
        URL(string: "\(scheme)://\(host)/\(entry.rawValue)")!
    }

    public static let home = URL(string: "\(scheme)://")!

    public static func entry(in url: URL) -> HandoverEntry? {
        guard url.scheme == scheme, url.host == host else { return nil }
        return HandoverEntry(rawValue: url.lastPathComponent)
    }
}
