import HimawariCore
import HimawariDesign
import HimawariSenses
import HimawariShare
import SwiftUI

struct HandoverEntryRows: View {
    var body: some View {
        ForEach(HandoverEntry.allCases, id: \.self) { entry in
            NavigationLink {
                HandoverEntryRoute(entry)
            } label: {
                LabeledContent {
                    Text(status(entry))
                } label: {
                    Label {
                        Text(entry.title).foregroundStyle(Color.hmText)
                    } icon: {
                        RowIcon(icon(entry))
                    }
                }
            }
        }
    }

    private func icon(_ entry: HandoverEntry) -> IconName {
        entry == .share ? .share2 : .brandSafari
    }

    private func status(_ entry: HandoverEntry) -> String {
        (entry == .share ? ShareEntryStatus.share : .safari).label
    }
}
