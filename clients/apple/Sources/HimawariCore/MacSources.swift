import Foundation

public struct MacSources: Codable, Sendable, Equatable {
    public enum Messages: String, Codable, Sendable {
        case on
        case off
        case notAllowed = "not_allowed"
    }

    public struct Folder: Codable, Sendable, Equatable {
        public let name: String
        public let canChange: Bool

        public init(name: String, canChange: Bool) {
            self.name = name
            self.canChange = canChange
        }
    }

    public let messages: Messages
    public let folders: [Folder]

    public init(messages: Messages, folders: [Folder]) {
        self.messages = messages
        self.folders = folders
    }
}

public struct SharingMac: Decodable, Sendable, Equatable, Identifiable {
    public let deviceId: String
    public let name: String
    public let sources: MacSources

    public var id: String { deviceId }

    public init(deviceId: String, name: String, sources: MacSources) {
        self.deviceId = deviceId
        self.name = name
        self.sources = sources
    }
}

public struct MacSourcesSnapshot: Decodable, Sendable, Equatable {
    public struct MessagesKept: Decodable, Sendable, Equatable {
        public let days: Int
        public let any: Bool

        public init(days: Int, any: Bool) {
            self.days = days
            self.any = any
        }
    }

    public let devices: [SharingMac]
    public let messagesKept: MessagesKept

    public init(devices: [SharingMac], messagesKept: MessagesKept) {
        self.devices = devices
        self.messagesKept = messagesKept
    }
}

public protocol MacSourcesTransport: Sendable {
    func macSources() async throws -> MacSourcesSnapshot
    func reportMacSources(_ sources: MacSources) async throws
}

extension DeviceAPI: MacSourcesTransport {
    private static let macSourcesPath = "devices/sources"

    public func macSources() async throws -> MacSourcesSnapshot {
        try decode(MacSourcesSnapshot.self, try await http.send(DeviceRequest(method: "GET", path: Self.macSourcesPath)))
    }

    public func reportMacSources(_ sources: MacSources) async throws {
        _ = try await http.send(DeviceRequest(method: "POST", path: Self.macSourcesPath, body: try JSONEncoder().encode(sources)))
    }
}

public actor MacSourcesReporter {
    private let transport: MacSourcesTransport
    private var reported: MacSources?
    private var latest: MacSources?
    private var sending = false

    public init(transport: MacSourcesTransport) {
        self.transport = transport
    }

    public func report(_ sources: MacSources) async {
        latest = sources
        guard !sending else { return }
        sending = true
        defer { sending = false }
        while let next = latest, next != reported {
            guard (try? await transport.reportMacSources(next)) != nil else { return }
            reported = next
        }
    }
}
