import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class SoulStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unsupported
        case failed
    }

    public enum Outcome: Equatable, Sendable {
        case saved
        case changedElsewhere
        case failed
    }

    public private(set) var phase: Phase = .loading
    public private(set) var soul: SoulSnapshot?
    public private(set) var working = false
    public var draft: String?

    @ObservationIgnored private let read: () async throws -> SoulSnapshot
    @ObservationIgnored private let readVersion: (Int) async throws -> SoulVersionDetail
    @ObservationIgnored private let send: (SoulEdit, Int) async throws -> Void

    public init(gateway: ManageGateway) {
        read = {
            try await gateway.read(.v2, "soul.read", decode: SoulSnapshot.decode)
        }
        readVersion = { version in
            try await gateway.read(.v2, "soul.version.read", payload: ["version": .number(Double(version))], decode: SoulVersionDetail.decode)
        }
        send = { edit, expected in try await edit.send(over: expected, through: gateway) }
    }

    init(shelf: SoulShelf?, failing: ManageGatewayError? = nil) {
        read = {
            guard let shelf else { throw ManageGatewayError.unknownType(.v2, "soul.read") }
            return shelf.snapshot
        }
        readVersion = { version in
            guard let detail = shelf?.detail(version) else { throw ManageGatewayError.malformedResponse }
            return detail
        }
        send = { edit, _ in
            if let failing { throw failing }
            shelf?.apply(edit)
        }
        soul = shelf?.snapshot
        phase = shelf == nil ? .unsupported : .loaded
    }

    public func load() async {
        do {
            soul = try await read()
            phase = .loaded
        } catch let error as ManageGatewayError where TimersStore.isUnsupported(error) {
            phase = .unsupported
        } catch {
            if phase != .loaded { phase = .failed }
        }
    }

    public func version(_ number: Int) async throws -> SoulVersionDetail {
        try await readVersion(number)
    }

    public func save(_ text: String) async -> Outcome {
        let outcome = await change(.text(text))
        if outcome == .saved { draft = nil }
        return outcome
    }

    public func restore(_ version: Int) async -> Outcome {
        await change(.version(version))
    }

    private func change(_ edit: SoulEdit) async -> Outcome {
        guard let current = soul, !working else { return .failed }
        working = true
        defer { working = false }
        do {
            try await send(edit, current.version)
        } catch ManageGatewayError.rejected(status: 409, _, _) {
            await load()
            return .changedElsewhere
        } catch {
            return .failed
        }
        await load()
        return .saved
    }
}

enum SoulEdit: Equatable, Sendable {
    case text(String)
    case version(Int)

    func send(over expected: Int, through gateway: ManageGateway) async throws {
        let text: JSONValue
        let version: JSONValue
        let action: String
        switch self {
        case .text(let words):
            action = "edit"
            text = .string(words)
            version = .null
        case .version(let number):
            action = "restore"
            text = .null
            version = .number(Double(number))
        }
        _ = try await gateway.command(
            .v2,
            "soul.change",
            payload: ["action": .string(action), "expectedVersion": .number(Double(expected)), "text": text, "version": version],
            options: ManageCommandOptions(confirmReason: M.soulChangeReason(self))
        )
    }
}

extension PendingApproval {
    private static let soulCapabilityRef = "soul.propose"

    var changesSoul: Bool { intent.capabilityRef == Self.soulCapabilityRef }
}

public struct SoulUndoer: Sendable {
    private let gateway: ManageGateway

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
    }

    init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public func undo(_ notice: SoulNotice) async throws {
        try await SoulEdit.version(notice.version - 1).send(over: notice.version, through: gateway)
    }
}
