import Foundation
import Observation

public struct GmailOverview: Decodable, Sendable, Equatable {
    public struct Connection: Decodable, Sendable, Equatable {
        public let status: String
        public let account: String?
        public let connectedAt: String?
    }

    public struct Check: Decodable, Sendable, Equatable {
        public let checkedAt: String
        public let verdict: String
    }

    public struct Account: Decodable, Sendable, Equatable {
        public let key: String
        public let account: String?
        public let status: String
        public let isDefault: Bool
        public let connectedAt: String
    }

    public let source: String
    public let connection: Connection
    public let accounts: [Account]
    public let dailyLimitReached: Bool
    public let decisions: [Check]

    private enum CodingKeys: String, CodingKey {
        case source, connection, accounts, dailyLimitReached, decisions
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        source = try values.decode(String.self, forKey: .source)
        connection = try values.decode(Connection.self, forKey: .connection)
        accounts = try values.decodeIfPresent([Account].self, forKey: .accounts) ?? []
        dailyLimitReached = try values.decode(Bool.self, forKey: .dailyLimitReached)
        decisions = try values.decode([Check].self, forKey: .decisions)
    }
}

public struct GmailWatching: Equatable, Sendable {
    public let on: Bool
    let perDay: Int
    let perCheck: Int
}

@MainActor
@Observable
public final class GmailStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unavailable
    }

    public enum Status: Equatable {
        case disconnected
        case connected(account: String?, since: Date?, lastRead: Date?)
        case needsReconnect(unreadSince: Date?)
    }

    public static let source = "gmail"
    static let callbackHost = "gmail-authorization"
    private static let notReadVerdicts: Set<String> = ["needs_owner", "failed"]

    public private(set) var phase: Phase = .loading
    public private(set) var overview: GmailOverview?
    public private(set) var connecting = false
    public private(set) var watching: GmailWatching?

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let callbackScheme: String?

    public init(gateway: ManageGateway, callbackScheme: String? = GmailStore.appCallbackScheme) {
        self.gateway = gateway
        self.callbackScheme = callbackScheme
    }

    init(overview: GmailOverview?) {
        gateway = ManageGateway(transport: UnreachableTransport())
        callbackScheme = nil
        self.overview = overview
        phase = overview == nil ? .unavailable : .loaded
    }

    public static var appCallbackScheme: String? {
        Bundle.main.bundleIdentifier?.lowercased()
    }

    public var available: Bool { phase == .loaded && overview != nil }

    public var accounts: [GmailOverview.Account] { overview?.accounts ?? [] }

    public var status: Status? {
        guard let overview else { return nil }
        switch overview.connection.status {
        case "connected":
            return .connected(
                account: overview.connection.account,
                since: overview.connection.connectedAt.flatMap(Timestamp.parse),
                lastRead: overview.decisions.first { !Self.notReadVerdicts.contains($0.verdict) }.flatMap { Timestamp.parse($0.checkedAt) }
            )
        case "needs_reconnect":
            let unread = overview.decisions.prefix { $0.verdict == "needs_owner" }.last
            return .needsReconnect(unreadSince: unread.flatMap { Timestamp.parse($0.checkedAt) })
        default:
            return .disconnected
        }
    }

    public func load() async {
        async let watchingLoaded: Void = loadWatching()
        await loadOverview()
        await watchingLoaded
    }

    private func loadOverview() async {
        do {
            let data = try await gateway.read(.v2, "proactive.overview.read")
            let loaded = try JSONDecoder().decode(Snapshot<GmailOverview>.self, from: data).payload
            guard loaded.source == Self.source else {
                overview = nil
                phase = .unavailable
                return
            }
            overview = loaded
            phase = .loaded
        } catch {
            if overview == nil { phase = .unavailable }
        }
    }

    public func connect(signIn: @MainActor (URL, String) async throws -> URL?) async -> ConnectionOutcome {
        guard let callbackScheme, !connecting else { return .failed }
        connecting = true
        defer { connecting = false }
        let outcome = await run(callbackScheme: callbackScheme, signIn: signIn)
        await load()
        return outcome
    }

    public func setWatching(_ on: Bool, reason: String) async throws {
        guard let current = watching, current.on != on else { return }
        if on {
            _ = try await gateway.command(
                .v2,
                "proactive.source.settings.set",
                payload: [
                    "source": .string(Self.source),
                    "enabled": .bool(true),
                    "perDay": .number(Double(current.perDay)),
                    "perCheck": .number(Double(current.perCheck)),
                ],
                options: ManageCommandOptions(confirmReason: reason)
            )
        } else {
            _ = try await gateway.command(
                .v2,
                "proactive.source.switch_off",
                payload: ["source": .string(Self.source)],
                options: ManageCommandOptions(confirmReason: reason)
            )
        }
        await loadWatching()
    }

    private func loadWatching() async {
        struct Limit: Decodable {
            let limit: Int
        }
        struct Source: Decodable {
            let source: String
            let enabled: Bool
            let perDay: Limit
            let perCheck: Limit
        }
        struct Sources: Decodable {
            let sources: [Source]
        }
        do {
            let data = try await gateway.read(.v2, "proactive.sources.read")
            let gmail = try JSONDecoder().decode(Snapshot<Sources>.self, from: data).payload.sources.first { $0.source == Self.source }
            watching = gmail.map { GmailWatching(on: $0.enabled, perDay: $0.perDay.limit, perCheck: $0.perCheck.limit) }
        } catch {
            return
        }
    }

    public func disconnect(reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "proactive.source.manage",
            payload: ["source": .string(Self.source), "action": .string("disconnect")],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public func disconnectAccount(_ key: String, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "proactive.account.disconnect",
            payload: ["source": .string(Self.source), "accountKey": .string(key)],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    public func makeDefault(_ key: String, reason: String) async throws {
        _ = try await gateway.command(
            .v2,
            "proactive.account.set_default",
            payload: ["source": .string(Self.source), "accountKey": .string(key)],
            options: ManageCommandOptions(confirmReason: reason)
        )
        await load()
    }

    private func run(callbackScheme: String, signIn: @MainActor (URL, String) async throws -> URL?) async -> ConnectionOutcome {
        await ConnectionAuthorization.run(
            gateway: gateway,
            connection: Self.source,
            callbackScheme: callbackScheme,
            callbackHost: Self.callbackHost,
            signIn: signIn
        )
    }

    static func state(in url: URL, scheme: String) -> String? {
        ConnectionAuthorization.state(in: url, scheme: scheme, host: callbackHost)
    }
}

private struct UnreachableTransport: DeviceTransport {
    func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        throw CancellationError()
    }
}
