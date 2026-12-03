import AuthenticationServices
import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

struct ChatLaunches: ViewModifier {
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var gmail: GmailConnector

    init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        _gmail = State(initialValue: GmailConnector(api: api, confirmKey: confirmKey))
    }

    func body(content: Content) -> some View {
        let session = webAuthenticationSession
        let gmail = gmail
        return content.environment(\.chatLaunchOption, { launch in
            if launch == "connect_gmail" { try await gmail.connect(using: session) }
        })
    }
}
