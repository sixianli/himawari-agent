import AuthenticationServices
import HimawariCore
import SwiftUI

public struct GmailConnectFailure: Error, Equatable {}

@MainActor
public final class GmailConnector {
    private let store: GmailStore

    public init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        store = GmailStore(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey)))
    }

    public func connect(using session: WebAuthenticationSession) async throws {
        let outcome = await store.connect { page, scheme in
            do {
                return try await session.authenticate(using: page, callback: .customScheme(scheme), additionalHeaderFields: [:])
            } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
                return nil
            }
        }
        if outcome != .connected && outcome != .cancelled { throw GmailConnectFailure() }
    }
}
