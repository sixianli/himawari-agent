import Foundation
import Observation

public struct ChatApp: Decodable, Sendable, Equatable, Identifiable {
    public let name: String
    public let title: String
    public let status: String

    public var id: String { name }

    public init(name: String, title: String, status: String) {
        self.name = name
        self.title = title
        self.status = status
    }

    public var connected: Bool { status == "connected" }
}

public struct ChatAppDetail: Decodable, Sendable, Equatable {
    public struct Field: Decodable, Sendable, Equatable, Identifiable {
        public let name: String
        public let title: String
        public let secret: Bool

        public var id: String { name }

        public init(name: String, title: String, secret: Bool) {
            self.name = name
            self.title = title
            self.secret = secret
        }
    }

    public let name: String
    public let title: String
    public let status: String
    public let fields: [Field]
    public let setupUrl: String
    public let openUrl: String?
    public let receiving: Bool?
    public let messagesLeft: Int?

    public init(
        name: String,
        title: String,
        status: String,
        fields: [Field],
        setupUrl: String,
        openUrl: String? = nil,
        receiving: Bool? = nil,
        messagesLeft: Int? = nil
    ) {
        self.name = name
        self.title = title
        self.status = status
        self.fields = fields
        self.setupUrl = setupUrl
        self.openUrl = openUrl
        self.receiving = receiving
        self.messagesLeft = messagesLeft
    }

    public var connected: Bool { status == "connected" }
    public var waitingForOwner: Bool { status == "waiting_for_owner" }
    public var needsReconnect: Bool { status == "needs_reconnect" }
    public var notReceiving: Bool { receiving == false }
}

public enum ChatAppConnectOutcome: Equatable, Sendable {
    case started(ChatAppDetail)
    case refusedCredentials
    case unreachable
    case failed
}

@MainActor
@Observable
public final class ChatAppsStore {
    static let listPath = "chat-apps/list"
    static let readPath = "chat-apps/read"
    static let connectPath = "chat-apps/connect"
    static let disconnectPath = "chat-apps/disconnect"

    public private(set) var apps: [ChatApp] = []
    public private(set) var details: [String: ChatAppDetail] = [:]
    public private(set) var unreadable: Set<String> = []
    public private(set) var connecting = false

    @ObservationIgnored private let gateway: ManageGateway?

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    init(apps: [ChatApp], details: [ChatAppDetail] = []) {
        gateway = nil
        self.apps = apps
        self.details = Dictionary(uniqueKeysWithValues: details.map { ($0.name, $0) })
    }

    public func load() async {
        guard let gateway else { return }
        struct Listed: Decodable {
            let apps: [ChatApp]
        }
        guard let data = try? await gateway.post(Self.listPath, body: [:]),
              let listed = try? JSONDecoder().decode(Listed.self, from: data)
        else { return }
        apps = listed.apps
    }

    public func read(_ name: String) async {
        guard let gateway else { return }
        struct Read: Decodable {
            let app: ChatAppDetail
        }
        do {
            let data = try await gateway.post(Self.readPath, body: ["app": .string(name)])
            keep(try JSONDecoder().decode(Read.self, from: data).app)
        } catch {
            unreadable.insert(name)
        }
    }

    static func ready(_ detail: ChatAppDetail, values: [String: String]) -> Bool {
        detail.fields.allSatisfy { !trimmed(values[$0.name]).isEmpty }
    }

    public func connect(_ detail: ChatAppDetail, values: [String: String], reason: String) async -> ChatAppConnectOutcome {
        guard let gateway, !connecting, Self.ready(detail, values: values) else { return .failed }
        connecting = true
        defer { connecting = false }
        struct Answer: Decodable {
            let outcome: String
            let app: ChatAppDetail?
        }
        let fields = Dictionary(uniqueKeysWithValues: detail.fields.map { ($0.name, JSONValue.string(Self.trimmed(values[$0.name]))) })
        do {
            let data = try await gateway.confirmedPost(
                Self.connectPath,
                body: ["app": .string(detail.name), "fields": .object(fields)],
                reason: reason
            )
            let answer = try JSONDecoder().decode(Answer.self, from: data)
            switch (answer.outcome, answer.app) {
            case ("started", let app?):
                keep(app)
                return .started(app)
            case ("refused_credentials", _): return .refusedCredentials
            case ("unreachable", _): return .unreachable
            default: return .failed
            }
        } catch {
            return .failed
        }
    }

    public func disconnect(_ name: String) async throws {
        guard let gateway else { return }
        _ = try await gateway.post(Self.disconnectPath, body: ["app": .string(name)])
        await read(name)
    }

    private func keep(_ detail: ChatAppDetail) {
        details[detail.name] = detail
        unreadable.remove(detail.name)
        apps = apps.map { $0.name == detail.name ? ChatApp(name: $0.name, title: $0.title, status: detail.status) : $0 }
    }

    private static func trimmed(_ value: String?) -> String {
        (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
