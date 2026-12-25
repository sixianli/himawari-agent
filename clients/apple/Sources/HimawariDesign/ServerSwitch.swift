import HimawariCore
import SwiftUI

public struct ServerSwitch<Label: View>: View {
    private let isOn: Bool
    private let change: @MainActor (Bool) async -> Void
    private let label: Label
    @State private var wish = SwitchWish()

    public init(isOn: Bool, change: @escaping @MainActor (Bool) async -> Void, @ViewBuilder label: () -> Label) {
        self.isOn = isOn
        self.change = change
        self.label = label()
    }

    public var body: some View {
        Toggle(isOn: Binding(get: { wish.shown(actual: isOn) }, set: { on in tapped(on) })) { label }
            .allowsHitTesting(!wish.waiting)
    }

    private func tapped(_ on: Bool) {
        guard wish.ask(on) else { return }
        Task {
            await change(on)
            wish.settle()
        }
    }
}
