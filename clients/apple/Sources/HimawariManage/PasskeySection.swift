import HimawariCore
import HimawariDesign
import Observation
import SwiftUI

@MainActor
@Observable
public final class PasskeyStore {
    public enum State: Equatable {
        case unknown
        case missing
        case creating
        case created
    }

    public private(set) var state: State = .unknown
    public private(set) var failed = false
    @ObservationIgnored private let status: @Sendable () async throws -> PasskeyStatus
    @ObservationIgnored private let create: @Sendable () async throws -> PasskeyStatus

    public init(status: @escaping @Sendable () async throws -> PasskeyStatus, create: @escaping @Sendable () async throws -> PasskeyStatus) {
        self.status = status
        self.create = create
    }

    public convenience init(api: DeviceAPI, ceremony: PasskeyCeremony) {
        self.init(status: { try await api.passkeyStatus() }, create: { try await api.createPasskey(ceremony: ceremony) })
    }

    public func load() async {
        guard state != .creating, let loaded = try? await status() else { return }
        state = loaded.created ? .created : .missing
    }

    public func createPasskey() async {
        guard state == .missing else { return }
        state = .creating
        do {
            state = try await create().created ? .created : .missing
        } catch SignInFlowError.passkeyNotCreated {
            state = .missing
        } catch {
            state = .missing
            failed = true
        }
    }

    public func dismissFailure() {
        failed = false
    }
}

public struct PasskeySection: View {
    let store: PasskeyStore

    public init(store: PasskeyStore) {
        self.store = store
    }

    public var body: some View {
        switch store.state {
        case .unknown:
            EmptyView()
        case .missing, .creating:
            Section {
                Button(M.passkeyCreate) {
                    Task { await store.createPasskey() }
                }
                .disabled(store.state == .creating)
                .accessibilityIdentifier("passkey.create")
            } header: {
                Text(M.passkeyTitle).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(M.passkeyExplain).foregroundStyle(Color.hmMuted)
            }
            .alert(M.passkeyFailed, isPresented: Binding(get: { store.failed }, set: { if !$0 { store.dismissFailure() } })) {
                Button(M.ok) {}
            }
        case .created:
            Section {
                LabeledContent(M.passkeyTitle) {
                    Text(M.passkeyCreated).foregroundStyle(Color.hmMuted)
                }
                    .accessibilityIdentifier("passkey.created")
            } header: {
                Text(M.passkeyTitle).foregroundStyle(Color.hmMuted)
            }
        }
    }
}
