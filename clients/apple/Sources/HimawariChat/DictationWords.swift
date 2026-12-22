#if os(iOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct DictationWords: View {
    let text: String
    let voice: any ChatVoiceInput
    let tallest: CGFloat
    let finish: () -> Void
    @State private var levels: [Double] = []
    @State private var height: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollView {
            words
                .chatType(DesignTokens.TypeScale.body, script: ChatScript.of(text))
                .foregroundStyle(Color.hmText)
                .textRenderer(VoiceWaveRenderer(levels: levels))
                .animation(.linear(duration: DesignTokens.Chat.inputWaveSeconds), value: levels)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture(perform: finish)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(text.isEmpty ? L.text("chat.dictate.listening") : text))
                .accessibilityIdentifier("chat.dictation")
                .accessibilityAction(named: Text(L.text("chat.dictate.stop")), finish)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(.bottom)
        .frame(height: min(max(height, tallest / DesignTokens.Chat.inputLines), tallest))
        .task(id: reduceMotion) {
            guard !reduceMotion else { return levels = [] }
            while !Task.isCancelled {
                let heard = voice.levels()
                if heard != levels { levels = heard }
                try? await Task.sleep(for: .seconds(DesignTokens.Chat.inputWaveSeconds))
            }
        }
    }

    private var words: Text {
        let said = text.isEmpty ? Text(L.text("chat.dictate.listening")).foregroundStyle(Color.hmMuted) : Text(verbatim: text)
        let wave = Text(verbatim: VoiceWaveRenderer.room).customAttribute(VoiceWaveMark())
        return Text("\(said)\u{00A0}\(wave)")
    }
}

struct VoiceWaveMark: TextAttribute {}

struct VoiceWaveRenderer: TextRenderer {
    static let room = "00"
    var animatableData: AnimatablePair<AnimatablePair<Double, Double>, AnimatablePair<Double, Double>>

    init(levels: [Double]) {
        let shown = VoiceLevel.lastFour(levels)
        animatableData = AnimatablePair(AnimatablePair(shown[0], shown[1]), AnimatablePair(shown[2], shown[3]))
    }

    private var bars: [Double] {
        [animatableData.first.first, animatableData.first.second, animatableData.second.first, animatableData.second.second]
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for line in layout {
            for run in line {
                if run[VoiceWaveMark.self] == nil {
                    context.draw(run)
                } else {
                    drawWave(in: run.typographicBounds.rect, context: &context)
                }
            }
        }
    }

    private func drawWave(in room: CGRect, context: inout GraphicsContext) {
        let unit = room.width / CGFloat(bars.count * 2 - 1)
        let tallest = room.height * DesignTokens.Chat.inputWaveShare
        let floor = DesignTokens.Chat.inputWaveFloor
        for (index, level) in bars.enumerated() {
            let height = tallest * (floor + (1 - floor) * CGFloat(level))
            let bar = CGRect(x: room.minX + unit * CGFloat(index * 2), y: room.midY - height / 2, width: unit, height: height)
            context.fill(Path(roundedRect: bar, cornerRadius: unit / 2), with: .color(Color.hmText))
        }
    }
}
#endif
