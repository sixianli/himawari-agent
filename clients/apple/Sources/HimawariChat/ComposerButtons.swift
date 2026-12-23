import CoreGraphics
import HimawariDesign

struct ComposerButtons: Equatable {
    enum Leading {
        case add
        case discard
    }

    enum Primary {
        case send
        case stop
        case talk
    }

    let leading: Leading
    let microphone: Bool
    let finish: Bool
    let stopBeside: Bool
    let primary: Primary?

    init(hasContent: Bool, answering: Bool, dictating: Bool = false, talks: Bool = false, inCall: Bool = false) {
        leading = dictating ? .discard : .add
        microphone = !hasContent && !dictating && !inCall
        finish = dictating
        stopBeside = (hasContent || inCall) && answering && !dictating
        if hasContent {
            primary = .send
        } else if inCall {
            primary = .talk
        } else if answering, !dictating {
            primary = .stop
        } else if talks, !dictating {
            primary = .talk
        } else {
            primary = nil
        }
    }
}

struct ComposerMetrics: Equatable {
    let line: CGFloat
    let row: CGFloat
    let dot: CGFloat
    let target: CGFloat
    let icon: CGFloat
    let tile: CGFloat

    init(textScale: CGFloat) {
        let body = DesignTokens.TypeScale.body
        line = (body.lineHeight ?? body.size) * textScale
        row = max(DesignTokens.Size.minTapTarget, line + 2 * DesignTokens.Chat.inputTextInset)
        dot = min(DesignTokens.Chat.inputDotMax, row - 2 * DesignTokens.Chat.inputDotInset)
        target = dot + 2 * DesignTokens.Chat.inputDotInset
        icon = dot * DesignTokens.Chat.inputIconShare
        tile = DesignTokens.Chat.inputTile * dot / (DesignTokens.Size.minTapTarget - 2 * DesignTokens.Chat.inputDotInset)
    }
}
