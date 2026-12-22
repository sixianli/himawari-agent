import HimawariManage
import HimawariSenses
import SwiftUI

extension HerSenses {
    @MainActor
    init(_ senses: SensesModel) {
        self.init(
            items: senses.items,
            opens: { senses.opens($0) },
            state: { senses.state($0) },
            label: { AnyView(SenseEntryLabel(model: senses, item: $0, access: $1)) },
            screen: { item, back in AnyView(SenseEntryScreen(model: senses, item: item, back: back)) },
            refresh: { await senses.refresh() },
            handover: AnyView(HandoverEntryRows())
        )
    }
}
