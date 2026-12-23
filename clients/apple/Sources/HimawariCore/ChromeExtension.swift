import Foundation

public struct ChromeExtensionStatus: Decodable, Sendable, Equatable {
    public let connected: Bool
    public let extensionVersion: String?
    public let chrome: String?

    enum CodingKeys: String, CodingKey {
        case connected
        case extensionVersion = "extension"
        case chrome
    }

    public init(connected: Bool, extensionVersion: String?, chrome: String?) {
        self.connected = connected
        self.extensionVersion = extensionVersion
        self.chrome = chrome
    }
}

public struct ChromeSocketTicket: Decodable, Sendable, Equatable {
    public let token: String
    public let expiresAt: String
}

public enum ChromeExtension {
    public static let hostName = "win.siyi.himawari.chrome"
    public static let folderName = "chrome-extension"
    public static let pageScriptsName = "browser-page-scripts.mjs"
    public static let messageLimit = 1024 * 1024

    public static func extensionId(manifest: Data) -> String? {
        guard let object = try? JSONSerialization.jsonObject(with: manifest) as? [String: Any],
              let key = object["key"] as? String,
              let der = Data(base64Encoded: key)
        else { return nil }
        let letters = Array("abcdefghijklmnop")
        return String(Hashing.sha256(der).prefix(16).flatMap { [letters[Int($0 >> 4)], letters[Int($0 & 0x0F)]] })
    }

    public static func isInstalled(at installed: URL, folder: URL, pageScripts: URL) -> Bool {
        let files = FileManager.default
        guard let names = try? files.contentsOfDirectory(atPath: folder.path) else { return false }
        return files.contentsEqual(atPath: pageScripts.path, andPath: installed.appendingPathComponent(pageScriptsName).path)
            && names.allSatisfy { files.contentsEqual(atPath: folder.appendingPathComponent($0).path, andPath: installed.appendingPathComponent($0).path) }
    }

    public static func origin(extensionId: String) -> String {
        "chrome-extension://\(extensionId)/"
    }

    public static func calledBy(arguments: [String], extensionId: String) -> Bool {
        arguments.dropFirst().contains(origin(extensionId: extensionId))
    }

    public static func calledByAnExtension(_ arguments: [String]) -> Bool {
        arguments.dropFirst().contains { $0.hasPrefix("chrome-extension://") }
    }

    public static func hostManifest(executable: String, extensionId: String) throws -> Data {
        let manifest: [String: Any] = [
            "name": hostName,
            "description": "Himawari",
            "path": executable,
            "type": "stdio",
            "allowed_origins": [origin(extensionId: extensionId)],
        ]
        return try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
    }

    public static func framed(_ message: Data) -> Data {
        var length = UInt32(message.count).littleEndian
        var framed = Data(bytes: &length, count: 4)
        framed.append(message)
        return framed
    }

    public static func unframed(_ buffer: Data) -> Data? {
        guard buffer.count >= 4 else { return nil }
        let bytes = [UInt8](buffer.prefix(4))
        let length = Int(UInt32(bytes[0]) | UInt32(bytes[1]) << 8 | UInt32(bytes[2]) << 16 | UInt32(bytes[3]) << 24)
        guard length <= messageLimit, buffer.count >= 4 + length else { return nil }
        return buffer.subdata(in: buffer.startIndex + 4 ..< buffer.startIndex + 4 + length)
    }

    public static func answer(origin: URL, token: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["origin": origin.absoluteString, "token": token], options: [.sortedKeys])
    }
}

extension DeviceAPI {
    public func chromeExtensionStatus() async throws -> ChromeExtensionStatus {
        try decode(ChromeExtensionStatus.self, try await http.send(DeviceRequest(method: "GET", path: "browser/chrome")))
    }

    public func chromeSocketTicket() async throws -> ChromeSocketTicket {
        try decode(ChromeSocketTicket.self, try await http.send(DeviceRequest(method: "POST", path: "browser/chrome/token", body: Data("{}".utf8))))
    }
}
