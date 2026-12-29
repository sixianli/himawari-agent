import Foundation

public protocol DeviceActionTransport: Sendable {
    func claimActions() async throws -> [DeviceActionDelivery]
    func reopenActions() async throws -> [DeviceActionDelivery]
    func reportAction(_ report: DeviceActionReport) async throws -> DeviceActionReportReply
    func reportSupportedActions(_ names: [String]) async throws -> [String]
    func abilities() async throws -> [DeviceAbility]
}

extension DeviceAPI: DeviceActionTransport {
    struct ActionsBody: Decodable { let actions: [DeviceActionDelivery] }

    public func claimActions() async throws -> [DeviceActionDelivery] {
        let data = try await http.send(DeviceRequest(method: "POST", path: "actions/claim", body: Data("{}".utf8)))
        return try decode(ActionsBody.self, data).actions
    }

    public func reopenActions() async throws -> [DeviceActionDelivery] {
        let data = try await http.send(DeviceRequest(method: "POST", path: "actions/open", body: Data("{}".utf8)))
        return try decode(ActionsBody.self, data).actions
    }

    public func reportAction(_ report: DeviceActionReport) async throws -> DeviceActionReportReply {
        do {
            let data = try await http.send(DeviceRequest(method: "POST", path: "actions/result", body: try JSONEncoder().encode(report)))
            struct Body: Decodable { let state: String; let replayed: Bool }
            let body = try decode(Body.self, data)
            return .recorded(state: body.state, replayed: body.replayed)
        } catch let DeviceAPIError.server(status, code, _) where status == 404 || status == 409 || status == 400 {
            return .refused(status: status, code: code)
        }
    }

    public func reportSupportedActions(_ names: [String]) async throws -> [String] {
        struct Body: Encodable { let actions: [String] }
        struct Reply: Decodable { let actions: [String] }
        let data = try await http.send(DeviceRequest(method: "POST", path: "actions/supported", body: try JSONEncoder().encode(Body(actions: names.sorted()))))
        return try decode(Reply.self, data).actions
    }

    public func abilities() async throws -> [DeviceAbility] {
        struct Reply: Decodable { let payload: DeviceAbilityList }
        guard let deviceId = http.currentCredentials?.deviceId else { throw DeviceAPIError.server(status: 401, code: "DEVICE_NOT_PAIRED") }
        let reply = try decode(Reply.self, try await gatewayCall("device.abilities.read", [String: String]()))
        return reply.payload.abilities.filter { $0.deviceId == deviceId }
    }

    public func issueConfirmChallenge() async throws -> String {
        struct Reply: Decodable { let challenge: String }
        let data = try await http.send(DeviceRequest(method: "POST", path: "approvals/challenge", body: Data("{}".utf8)))
        return try decode(Reply.self, data).challenge
    }

    public func undoAction(id: String, confirm: DeviceKeySigner?, reason: String) async throws -> DeviceActionUndoReply {
        struct Body: Encodable { let id: String }
        struct Reply: Decodable { let state: String }
        let body = try JSONEncoder().encode(Body(id: id))
        do {
            var challenge: String?
            if confirm != nil { challenge = try await issueConfirmChallenge() }
            let data = try await http.send(DeviceRequest(method: "POST", path: "actions/undo", body: body, nonce: challenge, confirmSigner: confirm, confirmReason: confirm == nil ? nil : reason))
            return .recorded(state: try decode(Reply.self, data).state)
        } catch let DeviceAPIError.server(status, _, _) where status == 404 {
            return .notFound
        } catch let DeviceAPIError.server(status, _, _) where status == 409 {
            return .notUndoable
        }
    }

    public func actionViews(finishedSince: Date? = nil) async throws -> [DeviceActionView] {
        struct Body: Decodable { let actions: [DeviceActionView] }
        let query = finishedSince.map { [URLQueryItem(name: "finishedSince", value: DeviceActionTime.stamp($0))] } ?? []
        return try decode(Body.self, try await http.send(DeviceRequest(method: "GET", path: "actions", query: query))).actions
    }

    static let approvalPageSize = 100
    static let approvalPageLimit = 5

    private struct GatewayEnvelope<Payload: Encodable>: Encodable {
        let gateway = "v2"
        let type: String
        let messageId: String
        let idempotencyKey: String?
        let dataClassification = "private"
        let risk: String
        let payload: Payload
    }

    private struct ListPayload: Encodable {
        let status: String
        let afterCursor: String?
        let limit: Int

        enum CodingKeys: String, CodingKey { case status, afterCursor, limit }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(status, forKey: .status)
            if let afterCursor { try container.encode(afterCursor, forKey: .afterCursor) } else { try container.encodeNil(forKey: .afterCursor) }
            try container.encode(limit, forKey: .limit)
        }
    }

    private struct DetailPayload: Encodable { let approvalRequestId: String }

    private struct RespondPayload: Encodable {
        let approvalRequestId: String
        let expectedRevision: Int
        let decision: String
        let semanticSnapshotHash: String
        let recentAuthenticationRef = "device"
        let purchase: PendingApproval.Purchase?

        enum CodingKeys: String, CodingKey {
            case approvalRequestId, expectedRevision, decision, semanticSnapshotHash, editedPayloadRef, recentAuthenticationRef, purchase
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(approvalRequestId, forKey: .approvalRequestId)
            try container.encode(expectedRevision, forKey: .expectedRevision)
            try container.encode(decision, forKey: .decision)
            try container.encode(semanticSnapshotHash, forKey: .semanticSnapshotHash)
            try container.encodeNil(forKey: .editedPayloadRef)
            try container.encode(recentAuthenticationRef, forKey: .recentAuthenticationRef)
            try container.encodeIfPresent(purchase, forKey: .purchase)
        }
    }

    private func gatewayCall<Payload: Encodable>(_ type: String, risk: String = "low", command: Bool = false, _ payload: Payload, nonce: String? = nil, confirm: DeviceKeySigner? = nil, reason: String? = nil, idleTimeout: TimeInterval? = nil) async throws -> Data {
        let identifier = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let envelope = GatewayEnvelope(type: type, messageId: "device-\(identifier)", idempotencyKey: command ? "device-\(identifier)" : nil, risk: risk, payload: payload)
        return try await http.send(DeviceRequest(method: "POST", path: "gateway", body: try JSONEncoder().encode(envelope), nonce: nonce, confirmSigner: confirm, confirmReason: reason, idleTimeout: idleTimeout))
    }

    static let answerIdleTimeout: TimeInterval = 12
    static let answerTries = 3

    private func untilHeard(_ answer: () async throws -> Void) async throws {
        for attempt in 1... {
            let round = http.connectionRound
            do {
                return try await answer()
            } catch let error as URLError where Self.mayHaveBeenLost(error) && attempt < Self.answerTries && !Task.isCancelled {
                http.leaveConnections(of: round)
            }
        }
    }

    static func mayHaveBeenLost(_ error: URLError) -> Bool {
        switch error.code {
        case .timedOut, .networkConnectionLost, .cannotConnectToHost: true
        default: false
        }
    }

    public func approvals(status: ApprovalStatus) async throws -> [PendingApproval] {
        struct Page: Decodable {
            struct Payload: Decodable { let itemRefs: [String]; let nextCursor: String? }
            let payload: Payload
        }
        struct Detail: Decodable { let payload: PendingApproval }
        var refs: [String] = []
        var cursor: String?
        for _ in 0..<Self.approvalPageLimit {
            let page = try decode(Page.self, try await gatewayCall("approval.list", ListPayload(status: status.rawValue, afterCursor: cursor, limit: Self.approvalPageSize)))
            refs += page.payload.itemRefs
            guard let next = page.payload.nextCursor else { break }
            cursor = next
        }
        var found: [PendingApproval] = []
        for ref in refs {
            let data = try await gatewayCall("approval.detail", DetailPayload(approvalRequestId: ref))
            found.append(try decode(Detail.self, data).payload)
        }
        return found
    }

    private struct AllowancePayload: Encodable {
        let approvalRequestId: String
        let allowFor: String
        let days: Int?

        enum CodingKeys: String, CodingKey { case approvalRequestId, allowFor, days }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(approvalRequestId, forKey: .approvalRequestId)
            try container.encode(allowFor, forKey: .allowFor)
            if let days { try container.encode(days, forKey: .days) } else { try container.encodeNil(forKey: .days) }
        }
    }

    public func allowanceDays() async throws -> Int {
        struct Snapshot: Decodable {
            struct Payload: Decodable { let allowanceDays: Int }
            let payload: Payload
        }
        return try decode(Snapshot.self, try await gatewayCall("memory.rules.read", [String: String]())).payload.allowanceDays
    }

    public func respond(to approval: PendingApproval, answer: ApprovalAnswer, allowFor: ApprovalAllowFor = .once, days: Int? = nil, confirm: DeviceKeySigner?, reason: String?) async throws -> ApprovalResponse {
        guard let confirm else { throw DeviceAPIError.server(status: 403, code: "CONFIRM_REQUIRED") }
        let approved = answer == .approved
        let allowance = approved && allowFor != .once && approval.allowanceChoices(days: days).contains(allowFor) ? allowFor : nil
        let signer = confirm.held()
        let payload = RespondPayload(
            approvalRequestId: approval.id,
            expectedRevision: approval.revision,
            decision: answer.rawValue,
            semanticSnapshotHash: approval.semanticSnapshotHash,
            purchase: approval.display?.purchase
        )
        do {
            try await untilHeard {
                if approved && (approval.recentAuthenticationRequired || allowance != nil) {
                    let challenge = try await issueConfirmChallenge()
                    _ = try await gatewayCall("approval.respond", risk: approval.finalRisk, command: true, payload, nonce: challenge, confirm: signer, reason: reason, idleTimeout: Self.answerIdleTimeout)
                } else {
                    _ = try await gatewayCall("approval.respond", risk: approval.finalRisk, command: true, payload, idleTimeout: Self.answerIdleTimeout)
                }
            }
        } catch let DeviceAPIError.server(status, _, _) where status == 409 {
            return .changed
        }
        guard let allowance else { return .recorded(status: payload.decision) }
        do {
            let challenge = try await issueConfirmChallenge()
            _ = try await gatewayCall(
                "approval.allowance.set",
                risk: "medium",
                command: true,
                AllowancePayload(approvalRequestId: approval.id, allowFor: allowance.rawValue, days: allowance == .days ? days : nil),
                nonce: challenge,
                confirm: signer,
                reason: reason
            )
            return .recorded(status: payload.decision)
        } catch {
            return .allowanceNotSaved
        }
    }
}
