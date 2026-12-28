import Foundation
import HimawariCore

public struct ThreadWordsPlacer: Sendable {
    private let gateway: ManageGateway

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        gateway = ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))
    }

    init(gateway: ManageGateway) {
        self.gateway = gateway
    }

    public func place(threadId: String, messageId: String, jobRunId: String?) async throws {
        let resultRef = try await gateway.uploadText("thread-action:place-words")
        _ = try await gateway.command(
            .threadV3,
            "thread.words.place",
            payload: [
                "threadId": .string(threadId),
                "messageId": .string(messageId),
                "jobRunId": jobRunId.map(JSONValue.string) ?? .null,
                "resultRef": .string(resultRef),
            ],
            options: ManageCommandOptions(confirmReason: M.placeWords)
        )
    }
}
