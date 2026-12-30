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
    public private(set) var choosing: [String: DeviceAbilityChoice] = [:]
    private(set) var phase = ReadPhase.loading
    private var problems: [String: String] = [:]

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let thisDevice: @Sendable () -> String?
    @ObservationIgnored private(set) var reading: Task<Void, Never>?
    @ObservationIgnored private var changes = 0

    public init(gateway: ManageGateway, thisDevice: @escaping @Sendable () -> String?) {
        self.gateway = gateway
        self.thisDevice = thisDevice
    }

    public var problem: String? {
        problems.isEmpty ? nil : Set(problems.values).sorted().joined(separator: "\n")
    }

    public func shownChoice(_ ability: DeviceAbility) -> DeviceAbilityChoice {
        choosing[ability.id] ?? ability.choice
    }

    func tryAgain() async {
        phase.tryAgain()
        await load()
    }

    public func load() async {
        let started = changes
        guard let deviceId = thisDevice() else { return }
        guard let read = try? await gateway.snapshot(.v2, Self.readType, as: DeviceAbilityList.self) else {
            phase.finish(false)
            return
        }
        guard started == changes else { return }
        abilities = read.abilities.filter { $0.deviceId == deviceId }
        phase.finish(true)
    }

    public func choose(_ ability: DeviceAbility, _ choice: DeviceAbilityChoice) async {
        guard choice != ability.choice, choosing[ability.id] == nil else { return }
        choosing[ability.id] = choice
        problems[ability.id] = nil
        let payload: JSONValue = ["abilityId": .string(ability.id), "choice": .string(choice.rawValue)]
        let asksFace = ClientCapabilities.find(.v2, Self.setType)?.requiredTier(payload: payload) == .change
        do {
            _ = try await gateway.command(.v2, Self.setType, payload: payload, options: ManageCommandOptions(confirmReason: L.format("abilities.confirm", ability.shownTitle, choice.label)))
            changes += 1
            abilities = abilities?.map { $0.id == ability.id ? $0.choosing(choice) : $0 }
            if asksFace { Haptics.shared.report(.faceIDSucceeded) }
        } catch ManageGatewayError.rejected(let status, _, _) where status == 403 {
            problems[ability.id] = DeviceActionsText.needsFace
        } catch ManageGatewayError.rejected(let status, _, _) where status == 404 || status == 409 {
            problems[ability.id] = DeviceActionsText.changed
        } catch {
            if asksFace { Haptics.shared.report(.faceIDFailed) }
            problems[ability.id] = DeviceActionsText.notSent
        }
        choosing[ability.id] = nil
        reading = Task { await load() }
    }
}

private extension DeviceAbility {
    func choosing(_ choice: DeviceAbilityChoice) -> DeviceAbility {
        DeviceAbility(abilityId: abilityId, deviceId: deviceId, action: action, title: title, choice: choice, choices: choices)
    }
}

extension DeviceAbilityChoice {
    var label: String { L.text("abilities.choice.\(rawValue)") }
}
