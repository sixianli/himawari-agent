import HimawariCore
import HimawariDesign
import HimawariSenses
import HimawariShare
import SwiftUI

struct HandoverEntryRows: View {
    var separated = true

    var body: some View {
        ForEach(Array(HandoverEntry.allCases.enumerated()), id: \.element) { index, entry in
            if separated, index > 0 { RowSeparator() }
            if separated {
                NavigationLink {
                    HandoverEntryRoute(entry)
                } label: {
                    SenseRow(
                        icon: icon(entry),
                        title: entry.title,
                        detail: entry.detail,
                        status: status(entry),
                        statusColor: Color.hmMuted
                    )
                }
                .buttonStyle(.pressable)
            } else {
                NavigationLink {
                    HandoverEntryRoute(entry)
                } label: {
                    LabeledContent {
                        Text(status(entry))
                    } label: {
                        Label {
                            Text(entry.title).foregroundStyle(Color.hmText)
                        } icon: {
                            Icon.listRow(icon(entry)).foregroundStyle(Color.hmGlyph)
                        }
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
