import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserLiveStatus: Equatable {
    let host: String?
    let state: String

    init(host: String? = nil, state: String) {
        self.host = host
        self.state = state
    }

    init(sight: BrowserSight.Phase?, words: BrowserSightWords?, driving: Bool, standing: BrowserLiveStanding, host: String?) {
        if let words, !(driving && sight == .needsYou) {
            self.init(state: words.short)
        } else {
            self.init(host: host, state: L.text(driving ? "browser.live.driving" : BrowserLiveView.standingKey(standing)))
        }
    }

    var whole: String {
        host.map { "\($0) · \(state)" } ?? state
    }
}

struct BrowserLiveStatusLine: View {
    let status: BrowserLiveStatus

    var body: some View {
        ViewThatFits(in: .horizontal) {
            Text(status.whole)
            if let host = status.host {
                HStack(spacing: 0) {
                    Text(host)
                        .truncationMode(.head)
                        .frame(minWidth: DesignTokens.Chat.liveHostRoom, idealWidth: DesignTokens.Chat.liveHostRoom, maxWidth: .infinity, alignment: .leading)
                    Text(" · \(status.state)")
                        .fixedSize()
                }
            }
            Text(status.state)
                .truncationMode(.middle)
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(status.whole))
    }
}
