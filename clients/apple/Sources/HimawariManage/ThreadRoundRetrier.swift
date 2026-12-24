import Foundation
import HimawariCore

public struct ThreadRoundRetrier: Sendable {
    private let gateway: ManageGateway

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
    }

    init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public func tryAgain(threadId: String, runId: String) async throws {
        let resultRef = try await gateway.uploadText("thread-action:retry")
        _ = try await gateway.command(
            .threadV3,
            "thread.run.retry",
            payload: [
                "threadId": .string(threadId),
                "runId": .string(runId),
                "resultRef": .string(resultRef),
            ],
            options: ManageCommandOptions(confirmReason: M.tryAgain, idempotencyKey: "thread-run-retry:\(runId)")
        )
    }
}
