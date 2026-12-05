import Foundation
import Observation

public struct WorkSetting: Decodable, Sendable, Equatable, Identifiable {
    public struct Text: Decodable, Sendable, Equatable {
        public let zh: String
        public let en: String
        public let ja: String

        enum CodingKeys: String, CodingKey {
            case zh = "zh-CN"
            case en
            case ja
        }

        var shown: String { M.text(zh, ja: ja, en: en) }
    }

    public let key: String
    public let value: Int
    public let defaultValue: Int
    public let minimum: Int
    public let maximum: Int
    public let overridden: Bool
    public let label: Text
    public let description: Text
    public let unitLabel: Text
    public var id: String { key }
}

public struct WorkSettings: Decodable, Sendable, Equatable {
    public let revision: Int
    public let enabled: Bool
    public let items: [WorkSetting]
}

@MainActor
@Observable
public final class WorkSettingsStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unavailable
    }

    public private(set) var phase: Phase = .loading
    public private(set) var settings: WorkSettings?

    @ObservationIgnored private let gateway: ManageGateway

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    init(gateway: ManageGateway, settings: WorkSettings) {
        self.gateway = gateway
        self.settings = settings
        phase = .loaded
    }

    public var items: [WorkSetting] { settings?.items ?? [] }

    public func item(_ key: String) -> WorkSetting? {
        items.first { $0.key == key }
    }

    public func load() async {
        do {
            let data = try await gateway.read(.v2, "think.settings.read")
            settings = try JSONDecoder().decode(Snapshot<WorkSettings>.self, from: data).payload
            phase = .loaded
        } catch {
            if settings == nil { phase = .unavailable }
        }
    }

    public func set(_ key: String, to value: Int?, reason: String) async throws {
        guard let settings else { return }
        do {
            _ = try await gateway.command(
                .v2,
                "think.settings.change",
                payload: [
                    "expectedRevision": .number(Double(settings.revision)),
                    "key": .string(key),
                    "value": value.map { .number(Double($0)) } ?? .null,
                ],
                options: ManageCommandOptions(confirmReason: reason)
            )
            await load()
        } catch {
            await load()
            throw error
        }
    }
}
