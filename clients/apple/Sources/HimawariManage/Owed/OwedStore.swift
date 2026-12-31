import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class OwedStore {
    public enum Phase: Equatable {
        case loading
        case loaded
        case unsupported
        case failed
    }

    public enum Change: String, Sendable {
        case drop
        case restore
    }

    public private(set) var phase: Phase = .loading
    public private(set) var items: [OwedThing] = []
    public private(set) var waits: [ToolWait] = []
    public private(set) var working: Set<String> = []
    public var failedChange = false

    @ObservationIgnored private let read: () async throws -> OwedSnapshot
    @ObservationIgnored private let send: (String, Change) async throws -> Void
    @ObservationIgnored private let answer: (OwedThing.Question, MessageOptions.Item) async throws -> Void

    public convenience init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        self.init(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)))
    }

    public init(gateway: ManageGateway) {
        let chooser = ThreadOptionChooser(gateway: gateway)
        read = { try await gateway.read(.v2, "owed.read", decode: OwedSnapshot.decode) }
        send = { id, change in
            _ = try await gateway.command(
                .v2,
                "owed.change",
                payload: ["itemId": .string(id), "action": .string(change.rawValue)],
                options: ManageCommandOptions(confirmReason: change == .drop ? M.owedDrop : M.owedPutBack)
            )
        }
        answer = { question, item in
            try await chooser.choose(threadId: question.threadId, messageId: question.messageId, options: question.options, item: item)
        }
    }

    init(items: [OwedThing]?, waits: [ToolWait] = [], failing: Bool = false) {
        let backend = OwedDemoBackend(items: items ?? [], waits: waits)
        read = {
            guard items != nil else { throw ManageGatewayError.unknownType(.v2, "owed.read") }
            return OwedSnapshot(items: backend.items, waits: backend.waits)
        }
        send = { id, change in
            if failing { throw ManageGatewayError.rejected(status: 409, code: nil) }
            backend.waits.removeAll { $0.itemId == id }
            backend.change(id) { thing in
                thing.status = change == .drop ? .dropped : thing.question == nil ? .owed : .asked
            }
        }
        answer = { question, _ in
            if failing { throw ManageGatewayError.rejected(status: 409, code: nil) }
            for id in backend.items.filter({ $0.question == question }).map(\.itemId) {
                backend.change(id) { $0.status = .doing }
            }
        }
        if let items {
            self.items = items
            self.waits = waits
            phase = .loaded
        } else {
            phase = .unsupported
        }
    }

    public var everOwed: Bool { !items.isEmpty || !waits.isEmpty }
    public var ready: [OwedThing] { OwedList.ready(items) }
    public var answerable: [OwedThing] { OwedList.answerable(items) }
    public var unanswerable: [OwedThing] { OwedList.unanswerable(items) }
    public var groups: [OwedGroup] { OwedList.groups(items) }
    public var past: [OwedThing] { OwedList.past(items) }

    public func item(_ id: String) -> OwedThing? { items.first { $0.itemId == id } }

    public func load() async {
        do {
            let snapshot = try await read()
            items = snapshot.items
            waits = snapshot.waits
            phase = .loaded
        } catch let error as ManageGatewayError where TimersStore.isUnsupported(error) {
            phase = .unsupported
        } catch {
            if phase != .loaded { phase = .failed }
        }
    }

    public func change(_ item: OwedThing, _ change: Change) async {
        await perform(on: item.itemId) { try await self.send(item.itemId, change) }
    }

    public func stopWaiting(_ wait: ToolWait) async {
        await perform(on: wait.itemId) { try await self.send(wait.itemId, .drop) }
    }

    public func accept(_ item: OwedThing) async {
        guard let question = item.question, let option = question.item else { return }
        await perform(on: item.itemId) { try await self.answer(question, option) }
    }

    private func perform(on itemId: String, _ operation: () async throws -> Void) async {
        guard !working.contains(itemId) else { return }
        working.insert(itemId)
        defer { working.remove(itemId) }
        do {
            try await operation()
        } catch {
            failedChange = true
        }
        await load()
    }
}

@MainActor
private final class OwedDemoBackend {
    var items: [OwedThing]
    var waits: [ToolWait]

    init(items: [OwedThing], waits: [ToolWait]) {
        self.items = items
        self.waits = waits
    }

    func change(_ id: String, _ edit: (inout OwedThing) -> Void) {
        guard let index = items.firstIndex(where: { $0.itemId == id }) else { return }
        edit(&items[index])
    }
}
