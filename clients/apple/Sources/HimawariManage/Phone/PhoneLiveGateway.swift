import Foundation
import HimawariCore

extension PhoneLiveActions {
    public static func through(_ api: DeviceAPI, confirmKey: DeviceKeySigner) -> PhoneLiveActions {
        through(ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))) { try await api.phoneCallLive(callId: $0) }
    }

    static func through(_ gateway: ManageGateway, connect: @escaping @Sendable (String) async throws -> PhoneLiveChannel) -> PhoneLiveActions {
        PhoneLiveActions(
            connect: connect,
            isOver: { callId in
                do {
                    return try await gateway.read(.v2, "phone.call.read", payload: ["callId": .string(callId)], decode: PhoneCallRecord.decode).call.state == .over
                } catch ManageGatewayError.rejected(status: 404, _, _) {
                    return false
                }
            },
            answer: { callId, questionId, yes in
                _ = try await gateway.command(
                    .v2,
                    "phone.call.answer",
                    payload: ["callId": .string(callId), "questionId": .string(questionId), "yes": .bool(yes)],
                    options: ManageCommandOptions(confirmReason: M.phoneAnswerReason(yes: yes))
                )
            },
            hangUp: { callId in
                _ = try await gateway.command(.v2, "phone.call.stop", payload: ["callId": .string(callId)], options: ManageCommandOptions(confirmReason: M.phoneHangUpReason))
            }
        )
    }
}
