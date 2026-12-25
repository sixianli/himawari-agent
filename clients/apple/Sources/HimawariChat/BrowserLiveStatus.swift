import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserLiveStatus: Equatable {
    let host: String?
    let state: String?

    init(host: String? = nil, state: String?) {
        self.host = host
        self.state = state
    }

    init(sight: BrowserSight.Phase?, words: BrowserSightWords?, driving: Bool, standing: BrowserLiveStanding, host: String?) {
        if let words, !(driving && sight == .needsYou) {
            self.init(state: words.short)
        } else {
            let who = driving ? L.text("browser.live.driving") : Self.who(standing)
            self.init(host: host, state: who ?? (host == nil ? L.text("browser.sight.thePage") : nil))
        }
    }

    private static func who(_ standing: BrowserLiveStanding) -> String? {
        switch standing {
        case .working: L.text("browser.live.watching")
        case .waitingForOwner: L.text("browser.live.waiting")
        case .stopped: L.text("browser.live.stopped")
        case .idle: nil
        }
    }

    var whole: String {
        [host, state].compactMap(\.self).joined(separator: " · ")
    }

    var spokenName: String {
        state == nil ? L.text("browser.live.title") : whole
    }

    var spokenValue: String {
        state == nil ? host ?? "" : ""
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
                    if let state = status.state {
                        Text(" · \(state)")
                            .fixedSize()
                    }
                }
            }
            Text(status.state ?? status.whole)
                .truncationMode(.middle)
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(status.spokenName))
        .accessibilityValue(Text(status.spokenValue))
    }
}
