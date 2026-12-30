import AuthenticationServices
import HimawariDesign
import SwiftUI

struct ConnectRow: View {
    let title: String
    let connecting: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(title)
                if connecting {
                    Spacer()
                    ProgressView()
                }
            }
        }
        .rowButton()
        .disabled(connecting)
    }
}

extension WebAuthenticationSession {
    @MainActor
    func returnFromSignIn(_ page: URL, _ scheme: String) async throws -> URL? {
        do {
            return try await authenticate(using: page, callback: .customScheme(scheme), additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return nil
        }
    }
}
