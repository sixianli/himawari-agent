import HimawariCore
import HimawariDesign
import SwiftUI

public struct SenseEntryLabel: View {
    private let model: SensesModel
    private let item: SenseItem
    private let access: String?

    public init(model: SensesModel, item: SenseItem, access: String?) {
        self.model = model
        self.item = item
        self.access = access
    }

    public var body: some View {
        LabeledContent {
            Text(access ?? model.state(item).label).foregroundStyle(Color.hmMuted)
        } label: {
            Label {
                Text(item.name).foregroundStyle(Color.hmText)
            } icon: {
                RowIcon(item.icon)
            }
        }
    }
}

public struct SenseEntryScreen: View {
    private let model: SensesModel
    private let item: SenseItem
    private let abilities: AnyView?
    private let back: () -> Void

    public init(model: SensesModel, item: SenseItem, abilities: AnyView? = nil, back: @escaping () -> Void) {
        self.model = model
        self.item = item
        self.abilities = abilities
        self.back = back
    }

    public var body: some View {
        SenseItemScreen(model: model, item: item, abilities: abilities, back: back)
            .alert(model.notice ?? "", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
                Button(L.text("detail.ok")) { model.notice = nil }
            }
    }
}

extension SensesModel {
    public func opens(_ item: SenseItem) -> Bool {
        state(item) != .serverUnsupported
    }
}
