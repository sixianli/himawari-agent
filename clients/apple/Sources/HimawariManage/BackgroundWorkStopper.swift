import Foundation
import HimawariCore

public struct BackgroundWorkStopper: Sendable {
    private let gateway: ManageGateway

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
    }

    init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public func stop(threadId: String, matter: String?) async throws {
        let resultRef = try await gateway.uploadText("thread-action:stop-background")
        _ = try await gateway.command(
            .threadV3,
            "thread.background.stop",
            payload: [
                "threadId": .string(threadId),
                "matter": matter.map(JSONValue.string) ?? .null,
                "resultRef": .string(resultRef),
            ],
            options: ManageCommandOptions(confirmReason: M.stopBackground)
        )
    }
}
