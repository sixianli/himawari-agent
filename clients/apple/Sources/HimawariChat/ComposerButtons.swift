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
    }

    let leading: Leading
    let microphone: Bool
    let finish: Bool
    let stopBeside: Bool
    let primary: Primary?

    init(hasContent: Bool, answering: Bool, dictating: Bool = false) {
        leading = dictating ? .discard : .add
        microphone = !hasContent && !dictating
        finish = dictating
        stopBeside = hasContent && answering && !dictating
        if hasContent {
            primary = .send
        } else if answering, !dictating {
            primary = .stop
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
        line = Self.line(textScale)
        row = Self.row(textScale)
        dot = Self.dot(textScale)
        target = dot + 2 * DesignTokens.Chat.inputDotInset
        icon = dot * DesignTokens.Chat.inputIconShare
        tile = DesignTokens.Chat.inputTile * (dot / Self.dot(1))
    }

    private static func line(_ textScale: CGFloat) -> CGFloat {
        let body = DesignTokens.TypeScale.body
        return (body.lineHeight ?? body.size) * textScale
    }

    private static func row(_ textScale: CGFloat) -> CGFloat {
        max(DesignTokens.Size.minTapTarget, line(textScale) + 2 * DesignTokens.Chat.inputTextInset)
    }

    private static func dot(_ textScale: CGFloat) -> CGFloat {
        min(DesignTokens.Chat.inputDotMax, row(textScale) - 2 * DesignTokens.Chat.inputDotInset)
    }
}
