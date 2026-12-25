import AuthenticationServices
import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

struct ChatLaunches: ViewModifier {
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var gmail: GmailConnector
    @State private var skills: SkillsStore

    init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        _skills = State(initialValue: SkillsStore(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))))
        _gmail = State(initialValue: GmailConnector(api: api, confirmKey: confirmKey))
    }

    func body(content: Content) -> some View {
        let session = webAuthenticationSession
        let gmail = gmail
        let skills = skills
        return content
            .environment(\.chatLaunchOption, { launch in
                if launch == "connect_gmail" { try await gmail.connect(using: session) }
            })
            .environment(\.chatNamableSkills, {
                await skills.load()
                return skills.skills.compactMap(NamedSkill.init)
            })
    }
}
