#if DEBUG && canImport(CryptoKit) && canImport(Security) && canImport(LocalAuthentication)
import Foundation
import HimawariCore
import SwiftUI

private final class DemoVaultKeys: VaultMasterKeyStoring, VaultManifestFloor, @unchecked Sendable {
    private let lock = NSLock()
    private var slots: [VaultKeySlot: Data] = [:]
    private var version = 0

    func read(_ slot: VaultKeySlot) throws -> Data? { lock.withLock { slots[slot] } }
    func write(_ slot: VaultKeySlot, _ key: Data) throws { lock.withLock { slots[slot] = key } }
    func remove(_ slot: VaultKeySlot) throws { lock.withLock { slots[slot] = nil } }
    func highest() -> Int { lock.withLock { version } }
    func record(_ version: Int) { lock.withLock { self.version = max(self.version, version) } }
}

private actor DemoVaultTransport: VaultTransport {
    private var manifest: VaultManifestSignature?
    private var items: [String: VaultSealedItem] = [:]
    private let now = ISO8601DateFormatter().string(from: Date())

    func snapshot() -> VaultSnapshot {
        VaultSnapshot(manifest: manifest, items: items.values.map { VaultStoredItem($0, updatedAt: now) }, pending: [])
    }

    func usage(itemId: String?) -> [VaultUsageEntry] {
        items.values
            .filter { $0.kind == .file && (itemId ?? $0.id) == $0.id }
            .map { VaultUsageEntry(requestId: "demo", itemId: $0.id, origin: "himawari-file:demo", outcome: .filled, at: now, purpose: $0.name) }
    }

    func change(_ change: VaultChange) -> VaultChangeOutcome {
        for item in change.upserts { items[item.id] = item }
        for id in change.deletes { items[id] = nil }
        manifest = change.manifest
        return .applied(change.manifest)
    }

    func approve(_ approval: VaultApproval, reason: String) -> VaultDecisionOutcome { .recorded }
    func deny(requestId: String, nonce: String) -> VaultDecisionOutcome { .recorded }
}

struct VaultFilesDemo: View {
    @State private var model: VaultModel
    @State private var sites = BrowserSitesModel(
        signedIn: [BrowserSignedInSite(host: "www.jal.co.jp", signedInAt: "2026-12-20T02:00:00.000Z"), BrowserSignedInSite(host: "no-picture.example", signedInAt: "2026-12-19T02:00:00.000Z")],
        kept: [BrowserKeptSite(host: "www.amazon.co.jp", usedAt: "2026-12-20T02:00:00.000Z")]
    )
    @State private var path: [VaultRoute] = []
    let payments: DoneActionsStore
    let settings: SettingsStore
    private let kept: [VaultItemValues]

    init(payments: DoneActionsStore, settings: SettingsStore, withFile: Bool) {
        self.payments = payments
        self.settings = settings
        let login = VaultItemValues(name: "bank.example.com", kind: .login, origins: ["https://bank.example.com"], values: ["username": "andy", "password": "first"], backgroundAllowed: false)
        let file = VaultItemValues(name: "11月工资单.pdf", kind: .file, origins: [], values: ["password": "second"], backgroundAllowed: false)
        kept = withFile ? [login, file] : [login]
        let keys = DemoVaultKeys()
        _model = State(initialValue: VaultModel(session: VaultSession(transport: DemoVaultTransport(), keys: keys, floor: keys, deviceId: "demo")))
    }

    var body: some View {
        NavigationStack(path: $path) {
            page(.list).navigationDestination(for: VaultRoute.self) { page($0) }
        }
        .task {
            for item in kept { try? await model.add(item) }
        }
    }

    private func page(_ route: VaultRoute) -> some View {
        VaultRouteView(route: route, model: model, sites: sites, settings: settings, payments: payments, nav: VaultNav(
            push: { path.append($0) },
            pop: { path.leave(route) },
            backToList: { path = [] }), close: nil)
    }
}
#endif
