import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class PhoneCards {
    public private(set) var cards: [String: PhoneCard] = [:]
    public private(set) var changing: Set<String> = []

    @ObservationIgnored private let read: @MainActor (String) async throws -> PhoneCard
    @ObservationIgnored private let send: @MainActor (PhoneCard, PhoneCardChange) async throws -> Void

    public convenience init(gateway: ManageGateway) {
        self.init(
            read: { callId in try await gateway.read(.v2, "phone.card.read", payload: ["callId": .string(callId)], decode: PhoneCard.decode) },
            send: { card, change in
                _ = try await gateway.command(.v2, "phone.card.change", payload: .object(change.payload(of: card)), options: ManageCommandOptions(confirmReason: M.phoneCardChangeReason(card.shop)))
            }
        )
    }

    init(
        read: @escaping @MainActor (String) async throws -> PhoneCard,
        send: @escaping @MainActor (PhoneCard, PhoneCardChange) async throws -> Void
    ) {
        self.read = read
        self.send = send
    }

    public func load(_ callId: String) async {
        do {
            cards[callId] = try await read(callId)
        } catch ManageGatewayError.rejected(status: 404, _, _) {
            cards[callId] = nil
        } catch {}
    }

    public func change(_ card: PhoneCard, _ change: PhoneCardChange) async -> Bool {
        guard changing.insert(card.callId).inserted else { return false }
        defer { changing.remove(card.callId) }
        let changed: Void? = try? await send(card, change)
        await load(card.callId)
        return changed != nil
    }

    public func callingNow(_ callId: String?) -> PhoneCallOpening? {
        guard let card = callId.flatMap({ cards[$0] }), card.callAt == nil else { return nil }
        return PhoneCallOpening(callId: card.callId, shop: card.shop)
    }
}

extension PhoneCardChange {
    func payload(of card: PhoneCard) -> [String: JSONValue] {
        [
            "callId": .string(card.callId),
            "revision": .number(Double(card.revision)),
            "times": times.map { .array($0.map { .object(["date": .string($0.date), "earliest": .string($0.earliest), "latest": .string($0.latest)]) }) } ?? .null,
            "mostYenPerPerson": mostYenPerPerson.map { .number(Double($0)) } ?? .null,
            "alsoTell": .array(alsoTell.map { .string($0) }),
            "callAt": callAt.map { .string($0.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: true))) } ?? .null,
            "tries": .number(Double(tries)),
        ]
    }
}
