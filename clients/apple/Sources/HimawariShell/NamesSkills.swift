import HimawariChat
import HimawariCore
import HimawariManage
import SwiftUI

struct NamesSkills: ViewModifier {
    @State private var skills: SkillsStore

    init(api: DeviceAPI, confirmKey: DeviceKeySigner) {
        _skills = State(initialValue: SkillsStore(gateway: ManageGateway(transport: SignedDeviceTransport(http: api.http, confirmKey: confirmKey))))
    }

    func body(content: Content) -> some View {
        let skills = skills
        return content
            .environment(\.chatNamableSkills, {
                await skills.load()
                return skills.skills.compactMap(NamedSkill.init)
            })
    }
}
