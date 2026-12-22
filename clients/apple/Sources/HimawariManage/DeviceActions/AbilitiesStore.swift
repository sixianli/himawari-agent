import Foundation
import HimawariCore
import HimawariDesign
import Observation

@MainActor
@Observable
public final class AbilitiesStore {
    static let readType = "device.abilities.read"
    static let setType = "device.ability.set"

    public private(set) var abilities: [DeviceAbility]?
    public private(set) var busy: Set<String> = []
    public private(set) var problem: String?

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let thisDevice: @Sendable () -> String?

    public init(gateway: ManageGateway, thisDevice: @escaping @Sendable () -> String?) {
        self.gateway = gateway
        self.thisDevice = thisDevice
    }

    public func load() async {
        guard
            let deviceId = thisDevice(),
            let data = try? await gateway.read(.v2, Self.readType),
            let read = try? JSONDecoder().decode(Snapshot<DeviceAbilityList>.self, from: data)
        else { return }
        abilities = read.payload.abilities.filter { $0.deviceId == deviceId }
    }

    public func choose(_ ability: DeviceAbility, _ choice: DeviceAbilityChoice) async {
        guard choice != ability.choice, !busy.contains(ability.id) else { return }
        busy.insert(ability.id)
        defer { busy.remove(ability.id) }
        problem = nil
        let payload: JSONValue = ["abilityId": .string(ability.id), "choice": .string(choice.rawValue)]
        let asksFace = ClientCapabilities.find(.v2, Self.setType)?.requiredTier(payload: payload) == .change
        do {
            _ = try await gateway.command(.v2, Self.setType, payload: payload, options: ManageCommandOptions(confirmReason: L.format("abilities.confirm", ability.shownTitle, choice.label)))
            if asksFace { Haptics.shared.report(.faceIDSucceeded) }
        } catch ManageGatewayError.rejected(let status, _, _) where status == 403 {
            problem = DeviceActionsText.needsFace
        } catch ManageGatewayError.rejected(let status, _, _) where status == 404 || status == 409 {
            problem = DeviceActionsText.changed
        } catch {
            if asksFace { Haptics.shared.report(.faceIDFailed) }
            problem = DeviceActionsText.notSent
        }
        await load()
    }
}

extension DeviceAbilityChoice {
    var label: String { L.text("abilities.choice.\(rawValue)") }
}
