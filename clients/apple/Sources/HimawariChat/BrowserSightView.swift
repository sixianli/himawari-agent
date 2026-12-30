import HimawariCore
import HimawariDesign
import SwiftUI

struct BrowserSightClock<Content: View>: View {
    @Environment(\.stillFrames) private var stillFrames
    let model: BrowserLiveModel
    @ViewBuilder let content: (BrowserSightWords?) -> Content

    var body: some View {
        if stillFrames {
            content(model.words(at: model.sightAt ?? .now))
        } else if let since = model.waitingSince {
            TimelineView(.periodic(from: since, by: 1)) { context in
                content(model.words(at: context.date))
            }
        } else {
            content(model.words(at: .now))
        }
    }
}

struct BrowserSightView: View {
    let model: BrowserLiveModel
    var offersAnotherTry = true
    var openOnPhone: ((URL) -> Void)?

    var body: some View {
        BrowserSightClock(model: model) { words in
            if let words, model.phase == .live {
                ViewThatFits(in: .vertical) {
                    said(words)
                    ScrollView { said(words) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("browser.sight.\(model.sight?.phase.rawValue ?? "")")
            } else if let ending {
                Text(ending)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .multilineTextAlignment(.center)
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityIdentifier("browser.live.ended")
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private var ways: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { wayButtons }
            VStack(spacing: 10) { wayButtons }
        }
        .padding(.top, 6)
    }

    @ViewBuilder
    private var wayButtons: some View {
        Button(L.text("browser.sight.again")) { Task { await model.openAgain() } }
            .prominentButton(ownAddress == nil ? .glass : .secondary)
            .fixedSize()
            .accessibilityIdentifier("browser.sight.again")
        if let openOnPhone, let ownAddress {
            Button(OwnDevice.text("browser.phone.open")) { openOnPhone(ownAddress) }
                .prominentButton()
                .fixedSize()
                .accessibilityIdentifier("browser.phone.open")
        }
    }

    private var ownAddress: URL? { openOnPhone == nil ? nil : model.ownAddress }

    private var ending: String? {
        switch model.phase {
        case .connecting, .live: nil
        case .ended(BrowserLiveModel.noPageReason), .ended(BrowserLiveModel.onMacReason): L.text("browser.live.noPage")
        case .ended: L.text("browser.live.ended")
        }
    }

    private func said(_ words: BrowserSightWords) -> some View {
        VStack(spacing: 10) {
            if !words.isOpening {
                Text(words.title)
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
            } else if words.details.isEmpty {
                ProgressView()
            }
            ForEach(words.details, id: \.self) { line in
                Text(line)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
            if offersAnotherTry, words.offersAnotherTry { ways }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(24)
        .frame(maxWidth: .infinity)
    }
}
