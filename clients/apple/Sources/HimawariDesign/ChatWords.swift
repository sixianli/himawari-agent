import CoreText
import Foundation
import HimawariCore
import SwiftUI

public enum ChatSpacing {
    private static let advances = TextMemo<CGFloat>(limit: 200)
    private static let spaced = TextMemo<AttributedString>(limit: 400)

    public static func key(of font: CTFont) -> String {
        "\(CTFontCopyPostScriptName(font))|\(CTFontGetSize(font))"
    }

    public static func advance(of character: String, font: CTFont) -> CGFloat {
        advances.value(for: "\(key(of: font))|\(character)") { _ in
            let attributes = [NSAttributedString.Key(kCTFontAttributeName as String): font]
            return CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(NSAttributedString(string: character, attributes: attributes)), nil, nil, nil))
        }
    }

    public static func kern(for rule: TextSpacing.Rule, font: CTFont) -> CGFloat {
        let size = CTFontGetSize(font)
        return switch rule {
        case .tighten: -size * TextSpacing.tightenShare
        case .gap: size * TextSpacing.gapShare
        case .spaceAsGap: size * TextSpacing.gapShare - advance(of: " ", font: font)
        }
    }

    public static func space(_ text: inout AttributedString, code: [NSRange] = [], font: CTFont) {
        for spot in TextSpacing.spots(in: String(text.characters), code: code) {
            guard let range = Range(spot.range, in: text) else { continue }
            let kern = text[range][AttributeScopes.SwiftUIAttributes.KerningAttribute.self] ?? 0
            text[range][AttributeScopes.SwiftUIAttributes.KerningAttribute.self] = kern + self.kern(for: spot.rule, font: font)
        }
    }

    static func words(_ text: String, font: CTFont) -> AttributedString {
        spaced.value(for: "\(key(of: font))|\(text)") { _ in
            var words = AttributedString(text)
            space(&words, font: font)
            return words
        }
    }
}

public struct ChatWords: View {
    private let text: String
    private let token: TypeToken
    private let pointed: NSRange?
    @ChatFace private var face

    public init(_ text: String, _ token: TypeToken, pointed: NSRange? = nil) {
        self.text = text
        self.token = token
        self.pointed = pointed
    }

    public var body: some View {
        let script = ChatScript.of(text)
        Text(words(ChatSpacing.words(text, font: face.font(token, script: script))))
            .chatType(token, script: script)
    }

    private func words(_ spaced: AttributedString) -> AttributedString {
        guard let pointed, let range = Range(pointed, in: spaced) else { return spaced }
        var marked = spaced
        marked[range][AttributeScopes.SwiftUIAttributes.BackgroundColorAttribute.self] = .hmReplyBar.opacity(DesignTokens.Chat.replyWordsFlashOwn)
        return marked
    }
}
