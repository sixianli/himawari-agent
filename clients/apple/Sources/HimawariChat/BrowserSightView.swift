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
            } else if !model.ended {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private func said(_ words: BrowserSightWords) -> some View {
        VStack(spacing: 10) {
            Text(words.title)
                .hmType(DesignTokens.TypeScale.navTitle)
                .foregroundStyle(Color.hmText)
            ForEach(words.details, id: \.self) { line in
                Text(line)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
            if words.offersAnotherTry {
                Button(L.text("browser.sight.again")) { Task { await model.openAgain() } }
                    .prominentButton()
                    .fixedSize()
                    .padding(.top, 6)
                    .accessibilityIdentifier("browser.sight.again")
            }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(24)
        .frame(maxWidth: .infinity)
    }
}
