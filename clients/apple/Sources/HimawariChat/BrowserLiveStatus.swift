import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserLiveStatus: Equatable {
    let host: String?
    let state: String?
    let inLittleRoom: InLittleRoom

    struct InLittleRoom: Equatable {
        let site: String?
        let state: String?
    }

    init(host: String? = nil, state: String?, inLittleRoom: InLittleRoom? = nil) {
        self.host = host
        self.state = state
        self.inLittleRoom = inLittleRoom ?? InLittleRoom(site: host, state: state)
    }

    init(sight: BrowserSight.Phase?, words: BrowserSightWords?, driving: Bool, standing: BrowserLiveStanding, host: String?) {
        if let words, !(driving && sight == .needsYou) {
            self.init(state: words.short, inLittleRoom: InLittleRoom(site: words.site, state: words.outcome))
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
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric private var siteRoom = DesignTokens.Chat.liveHostRoom

    private static let linesOfLargeText = 2
    private static let smallestShareOfLargeText: CGFloat = 0.5

    var body: some View {
        let little = status.inLittleRoom
        ViewThatFits(in: .horizontal) {
            Text(status.whole)
                .lineLimit(1)
            if let site = little.site {
                HStack(spacing: 0) {
                    Text(site)
                        .truncationMode(.head)
                        .frame(minWidth: siteRoom, idealWidth: siteRoom, maxWidth: .infinity, alignment: .leading)
                    if let state = little.state {
                        Text(" · \(state)")
                            .fixedSize()
                    }
                }
                .lineLimit(1)
            }
            Text(little.state ?? status.whole)
                .lineLimit(1)
            Text(little.state ?? status.whole)
                .truncationMode(.middle)
                .lineLimit(typeSize.isAccessibilitySize ? Self.linesOfLargeText : 1)
                .minimumScaleFactor(typeSize.isAccessibilitySize ? Self.smallestShareOfLargeText : 1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(status.spokenName))
        .accessibilityValue(Text(status.spokenValue))
    }
}
