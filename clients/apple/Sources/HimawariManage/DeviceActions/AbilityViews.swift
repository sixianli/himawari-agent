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

struct AbilitiesCard: View {
    let model: DeviceActionsModel
    let abilities: [DeviceAbility]

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Senses.factGap) {
            GroupedSection(Text(L.text("abilities.title"))) {
                ForEach(Array(abilities.enumerated()), id: \.element.id) { index, ability in
                    if index > 0 { RowSeparator() }
                    AbilityCardRow(model: model, ability: ability)
                }
            }
            note(L.text("abilities.outsideNote"), Color.hmMuted)
            if let problem = model.abilityStore.problem {
                note(problem, Color.hmDanger)
            }
        }
    }

    private func note(_ text: String, _ color: Color) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, DesignTokens.Senses.footnotePaddingX)
    }
}

private struct AbilityCardRow: View {
    let model: DeviceActionsModel
    let ability: DeviceAbility
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap))
            : AnyLayout(HStackLayout(spacing: DesignTokens.Size.rowGap))
        layout {
            VStack(alignment: .leading, spacing: DesignTokens.Senses.factLabelGap) {
                AbilityLabel(ability: ability)
            }
            .hmType(DesignTokens.TypeScale.body)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityHidden(true)
            AbilityPicker(model: model, ability: ability) { AbilityLabel(ability: ability) }
                .labelsHidden()
                .tint(Color.hmMuted)
        }
        .frame(minHeight: DesignTokens.Size.rowMinHeight)
    }
}
