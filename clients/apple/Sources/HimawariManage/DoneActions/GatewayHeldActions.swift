import Foundation
import HimawariCore

public struct GatewayHeldActions: HeldActionsSource {
    private let gateway: ManageGateway

    public init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public init(http: DeviceHTTPClient, confirmKey: DeviceKeySigner) {
        gateway = ManageGateway(transport: SignedDeviceTransport(http: http, confirmKey: confirmKey))
    }

    public func held(threadId: String) async throws -> [DoneAction] {
        let payload: JSONValue = ["threadId": .string(threadId), "before": .null]
        return try await gateway.read(.v2, "actions.read", payload: payload, decode: DoneActionsSnapshot.decode).entries
    }

    public func withdraw(_ entryIds: [String]) async throws {
        _ = try await gateway.command(
            .v2,
            "actions.change",
            payload: ["entryIds": .array(entryIds.map { .string($0) }), "action": .string(DoneActionsStore.Change.withdraw.rawValue)],
            options: ManageCommandOptions(confirmReason: M.doneActionsReason(.withdraw, entryIds.count))
        )
    }
}
