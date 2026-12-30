import HimawariCore
import HimawariDesign
import SwiftUI

struct AbilityPicker<Label: View>: View {
    let model: DeviceActionsModel
    let ability: DeviceAbility
    @ViewBuilder let label: Label

    var body: some View {
        Picker(selection: Binding(
            get: { model.abilityStore.shownChoice(ability) },
            set: { choice in Task { await model.choose(ability, choice) } }
        )) {
            ForEach(ability.choices, id: \.self) { choice in
                Text(choice.label).tag(choice)
            }
        } label: {
            label
        }
        .pickerStyle(.menu)
        .disabled(model.abilityStore.choosing[ability.id] != nil)
        .accessibilityIdentifier("ability-\(ability.action)")
    }
}

struct AbilityLabel: View {
    let ability: DeviceAbility

    var body: some View {
        Text(ability.shownTitle).foregroundStyle(Color.hmText)
        if let until = ability.until.flatMap(DeviceActionTime.parse) {
            Text(L.format("abilities.until", SystemDate.dayAndTime(until))).foregroundStyle(Color.hmMuted)
        }
    }
}

struct AbilitiesListSection: View {
    let model: DeviceActionsModel
    let abilities: [DeviceAbility]

    var body: some View {
        if !abilities.isEmpty {
            Section {
                ForEach(abilities) { ability in
                    AbilityPicker(model: model, ability: ability) { AbilityLabel(ability: ability) }
                }
            } header: {
                Text(L.text("abilities.title")).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(L.text("abilities.outsideNote")).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct SenseAbilities: View {
    let model: DeviceActionsModel
    let permissionId: String

    var body: some View {
        let abilities = model.usableAbilities(under: permissionId)
        AbilitiesListSection(model: model, abilities: abilities)
        if model.showsAbilities(under: permissionId) {
            AbilityProblemRow(store: model.abilityStore)
        }
    }
}

struct ReadingAbilities: View {
    let model: DeviceActionsModel
    let permissionId: String

    var body: some View {
        let abilities = model.usableAbilities(under: permissionId)
        if !abilities.isEmpty {
            Section {
                ForEach(abilities) { ability in
                    AbilityPicker(model: model, ability: ability) { AbilityLabel(ability: ability) }
                }
            }
        }
        if model.showsAbilities(under: permissionId) {
            AbilityProblemRow(store: model.abilityStore)
        }
    }
}

struct AbilityProblemRow: View {
    let store: AbilitiesStore

    var body: some View {
        if store.phase == .failed {
            Section {
                Button(M.tryAgain) { Task { await store.tryAgain() } }
            } header: {
                Text(L.text("abilities.title")).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(L.text("abilities.notRead")).foregroundStyle(Color.hmDanger)
            }
        }
        if let problem = store.problem {
            Text(problem)
                .font(.footnote)
                .foregroundStyle(Color.hmDanger)
                .outsideRowCard()
        }
    }
}
