import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class PhoneStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unsupported
        case failed
    }

    public enum RecordPhase: Equatable {
        case loading
        case loaded(PhoneCallRecord)
        case failed
    }

    public nonisolated static let mostYen = 1_000_000

    nonisolated static func yenAMonth(typed: String) -> Int? {
        let digits = typed.compactMap(\.wholeNumberValue).filter((0...9).contains)
        guard !digits.isEmpty, digits.count == typed.count, let yen = Int(digits.map(String.init).joined()), yen <= mostYen else { return nil }
        return yen
    }

    public private(set) var phase: Phase = .loading
    public private(set) var phone: HimawariPhone?
    public private(set) var callsPhase: Phase = .loading
    public private(set) var calls: [PhoneCall] = []
    public private(set) var more: String?
    public private(set) var loadingMore = false
    public private(set) var records: [String: RecordPhase] = [:]
    public private(set) var changing = false
    public var failedChange = false

    @ObservationIgnored private let backend: PhoneBackend

    public init(gateway: ManageGateway) {
        backend = PhoneBackend(
            phone: { try await gateway.read(.v2, "phone.read", decode: HimawariPhone.decode) },
            calls: { before in
                try await gateway.read(.v2, "phone.calls.read", payload: ["before": before.map { .string($0) } ?? .null], decode: PhoneCalls.decode)
            },
            record: { callId in
                try await gateway.read(.v2, "phone.call.read", payload: ["callId": .string(callId)], decode: PhoneCallRecord.decode)
            },
            change: { pause in
                _ = try await gateway.command(.v2, "phone.change", payload: ["action": .string(pause ? "pause" : "resume")], options: ManageCommandOptions(confirmReason: M.phoneReason(pause: pause)))
            },
            limit: { yen in
                _ = try await gateway.command(.v2, "phone.limit.change", payload: ["mostYenAMonth": .number(Double(yen))], options: ManageCommandOptions(confirmReason: M.phoneLimitReason(yen)))
            },
            allow: { shop in
                _ = try await gateway.command(.v2, "phone.shop.allow", payload: ["number": .string(shop.number)], options: ManageCommandOptions(confirmReason: M.phoneAllowReason(shop.shop)))
            }
        )
    }

    init(backend: PhoneBackend, phone: HimawariPhone? = nil) {
        self.backend = backend
        self.phone = phone
        if phone != nil { phase = .loaded }
    }

    public func load() async {
        do {
            phone = try await backend.phone()
            phase = .loaded
        } catch let error as ManageGatewayError where TimersStore.isUnsupported(error) {
            phase = .unsupported
        } catch {
            if phase != .loaded { phase = .failed }
        }
    }

    public func loadCalls() async {
        do {
            let page = try await backend.calls(nil)
            calls = page.calls
            more = page.more
            callsPhase = .loaded
        } catch {
            if callsPhase != .loaded { callsPhase = .failed }
        }
    }

    public func loadMoreCalls() async {
        guard let before = more, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        guard let page = try? await backend.calls(before), more == before else { return }
        let shown = Set(calls.map(\.callId))
        calls += page.calls.filter { !shown.contains($0.callId) }
        more = page.more
    }

    public func record(_ callId: String) -> RecordPhase { records[callId] ?? .loading }

    public func loadRecord(_ callId: String) async {
        do {
            records[callId] = .loaded(try await backend.record(callId))
        } catch {
            if case .loaded = record(callId) { return }
            records[callId] = .failed
        }
    }

    public func setPaused(_ paused: Bool) async {
        guard phone?.paused != paused else { return }
        await change { [backend] in try await backend.change(paused) }
    }

    @discardableResult
    public func setMostYenAMonth(_ yen: Int) async -> Bool {
        guard phone?.mostYenAMonth != yen else { return true }
        return await change { [backend] in try await backend.limit(yen) }
    }

    public func allow(_ shop: HimawariPhone.ShopRefusingAi) async {
        await change { [backend] in try await backend.allow(shop) }
    }

    @discardableResult
    private func change(_ send: @MainActor () async throws -> Void) async -> Bool {
        guard !changing, phone != nil else { return false }
        changing = true
        defer { changing = false }
        do {
            try await send()
        } catch {
            failedChange = true
            return false
        }
        await load()
        return true
    }
}

struct PhoneBackend {
    var phone: @MainActor () async throws -> HimawariPhone
    var calls: @MainActor (String?) async throws -> PhoneCalls
    var record: @MainActor (String) async throws -> PhoneCallRecord
    var change: @MainActor (Bool) async throws -> Void
    var limit: @MainActor (Int) async throws -> Void
    var allow: @MainActor (HimawariPhone.ShopRefusingAi) async throws -> Void
}
