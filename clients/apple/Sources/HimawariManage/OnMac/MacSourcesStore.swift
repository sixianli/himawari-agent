import HimawariCore
import Observation

@MainActor
@Observable
public final class MacSourcesStore {
    enum Problem: Equatable {
        case unread
        case notDeleted
    }

    private(set) var snapshot: MacSourcesSnapshot?
    private(set) var problem: Problem?
    private(set) var deleting = false
    @ObservationIgnored private let read: @Sendable () async throws -> MacSourcesSnapshot
    @ObservationIgnored private let deleteKept: @Sendable (_ reason: String) async throws -> Void

    init(read: @escaping @Sendable () async throws -> MacSourcesSnapshot, deleteKept: @escaping @Sendable (_ reason: String) async throws -> Void) {
        self.read = read
        self.deleteKept = deleteKept
    }

    convenience init(api: DeviceAPI, confirmation: ConfirmationSigner) {
        let gateway = SensesGateway(api: api, confirmation: confirmation)
        self.init(
            read: { try await api.macSources() },
            deleteKept: { _ = try await gateway.delete(.types(["message.text"], deviceId: nil), reason: $0) }
        )
    }

    var macs: [SharingMac] { snapshot?.devices ?? [] }
    var folderCount: Int { macs.reduce(0) { $0 + $1.sources.folders.count } }
    var keptDays: Int? { snapshot?.messagesKept.days }
    var keepsMessages: Bool { snapshot?.messagesKept.any ?? false }
    var readsMessages: Bool { macs.contains { $0.sources.messages != .off } }

    var messages: MacSources.Messages {
        let states = macs.map(\.sources.messages)
        if states.contains(.on) { return .on }
        return states.contains(.notAllowed) ? .notAllowed : .off
    }

    func load() async {
        do {
            snapshot = try await read()
            problem = nil
        } catch {
            problem = .unread
        }
    }

    func deleteMessages(reason: String) async {
        guard !deleting else { return }
        deleting = true
        defer { deleting = false }
        do {
            try await deleteKept(reason)
            await load()
        } catch SensesGatewayError.confirmationCancelled {
            return
        } catch {
            problem = .notDeleted
        }
    }
}

#if DEBUG
extension MacSourcesStore {
    static func demo() -> MacSourcesStore {
        let kept = DemoMacSources()
        return MacSourcesStore(read: { await kept.snapshot }, deleteKept: { _ in await kept.delete() })
    }
}

private actor DemoMacSources {
    private var any = true

    var snapshot: MacSourcesSnapshot {
        MacSourcesSnapshot(
            devices: [SharingMac(deviceId: "demo-mac", name: "MacBook Air", sources: MacSources(messages: .on, folders: [
                MacSources.Folder(name: "工作", canChange: false),
                MacSources.Folder(name: "下载", canChange: true),
            ]))],
            messagesKept: MacSourcesSnapshot.MessagesKept(days: 30, any: any)
        )
    }

    func delete() { any = false }
}
#endif
