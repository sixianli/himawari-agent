import CoreText
import Foundation
import SwiftUI
#if canImport(UIKit)
import UIKit
typealias PlatformFont = UIFont
typealias PlatformFontDescriptor = UIFontDescriptor
#elseif canImport(AppKit)
import AppKit
typealias PlatformFont = NSFont
typealias PlatformFontDescriptor = NSFontDescriptor
#endif

public enum ChatScript: String, Hashable, Sendable {
    case chinese
    case japanese

    public var language: String {
        switch self {
        case .chinese: "zh-Hans"
        case .japanese: "ja"
        }
    }

    public static func of(_ text: String) -> ChatScript {
        guard text.unicodeScalars.contains(where: isKana) else { return .chinese }
        return japaneseFontDraws(String.UnicodeScalarView(text.unicodeScalars.filter(isHan))) ? .japanese : .chinese
    }

    private static func japaneseFontDraws(_ scalars: String.UnicodeScalarView) -> Bool {
        let japanese = ChatFont.make(size: 16, semibold: false, script: .japanese)
        return scalars.isEmpty || ChatFont.draws(String(scalars), with: ChatFont.eastAsian(beside: japanese))
    }

    static func isHan(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0x20000...0x3FFFF: true
        default: false
        }
    }

    static func isKana(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3041...0x30FF, 0x31F0...0x31FF, 0xFF66...0xFF9F: true
        default: false
        }
    }
}

public enum ChatFontChoice: Hashable, Sendable {
    case system
    case serif
    case family(String)

    private static let familyPrefix = "family:"

    public init(stored: String?) {
        switch stored {
        case "serif":
            self = .serif
        case let value? where value.hasPrefix(Self.familyPrefix) && value.count > Self.familyPrefix.count:
            self = .family(String(value.dropFirst(Self.familyPrefix.count)))
        default:
            self = .system
        }
    }

    public var stored: String {
        switch self {
        case .system: "system"
        case .serif: "serif"
        case let .family(name): Self.familyPrefix + name
        }
    }

    public var familyName: String? {
        if case let .family(name) = self { return name }
        return nil
    }
}

public enum ChatTextSize {
    public static let steps = -3...4
    public static let standard = 0

    public static func clamped(_ step: Int) -> Int {
        min(max(step, steps.lowerBound), steps.upperBound)
    }

    public static func shifted(_ size: DynamicTypeSize, by step: Int) -> DynamicTypeSize {
        let all = DynamicTypeSize.allCases
        guard let index = all.firstIndex(of: size) else { return size }
        return all[min(max(index + clamped(step), 0), all.count - 1)]
    }
}

extension EnvironmentValues {
    @Entry public var chatFont: ChatFontChoice = .system
    @Entry public var chatSizeStep: Int = ChatTextSize.standard
}

public enum ChatFont {
    public static let fullWidthPunctuationTypesetting = "en"
    public static let chineseSerifRegular = "NotoSerifSC-Regular"
    public static let chineseSerifSemibold = "NotoSerifSC-SemiBold"
    public static let japaneseSerifRegular = "NotoSerifJP-Regular"
    public static let japaneseSerifSemibold = "NotoSerifJP-SemiBold"

    public static let registered: Bool = {
        let names = [chineseSerifRegular, chineseSerifSemibold, japaneseSerifRegular, japaneseSerifSemibold]
        let urls = names.compactMap {
            Bundle.module.url(forResource: $0, withExtension: "otf", subdirectory: "Fonts") ?? Bundle.module.url(forResource: $0, withExtension: "otf")
        }
        return urls.count == names.count && urls.allSatisfy { CTFontManagerRegisterFontsForURL($0 as CFURL, .process, nil) }
    }()

    private static let madeLock = NSLock()
    nonisolated(unsafe) private static var made: [String: PlatformFont] = [:]

    public static func make(size: CGFloat, semibold: Bool, choice: ChatFontChoice = .system, script: ChatScript = .chinese) -> CTFont {
        platform(size: size, semibold: semibold, choice: choice, script: script) as CTFont
    }

    #if canImport(UIKit)
    public static func uiFont(size: CGFloat, semibold: Bool, choice: ChatFontChoice, script: ChatScript) -> UIFont {
        platform(size: size, semibold: semibold, choice: choice, script: script)
    }
    #endif

    static func platform(size: CGFloat, semibold: Bool, choice: ChatFontChoice, script: ChatScript) -> PlatformFont {
        cached("\(size)|\(semibold)|\(choice.stored)|\(script.rawValue)") {
            build(size: size, semibold: semibold, choice: choice, script: script, styled: nil)
        }
    }

    @MainActor
    static func platform(size: CGFloat, semibold: Bool, choice: ChatFontChoice, script: ChatScript, following style: ChatTextStyle) -> PlatformFont {
        cached("\(size)|\(semibold)|\(choice.stored)|\(script.rawValue)|\(style.style)|\(style.textSize)|\(style.boldText)") {
            build(size: size, semibold: semibold, choice: choice, script: script, styled: style.descriptor(semibold: semibold))
        }
    }

    static func eastAsian(beside font: CTFont) -> CTFont {
        drawing("\u{4E00}", beside: font)
    }

    static func draws(_ text: String, with font: CTFont) -> Bool {
        let units = Array(text.utf16)
        var glyphs = [CGGlyph](repeating: 0, count: units.count)
        return CTFontGetGlyphsForCharacters(font, units, &glyphs, units.count)
    }

    private static func drawing(_ text: String, beside font: CTFont) -> CTFont {
        CTFontCreateForString(font, text as CFString, CFRange(location: 0, length: text.utf16.count))
    }

    public static func settled(_ text: String, font: CTFont) -> [(range: NSRange, font: CTFont)] {
        guard !text.utf8.allSatisfy({ $0 < 0x80 }) else { return [] }
        let eastAsian = eastAsian(beside: font)
        var chosen: [Character: CTFont] = [:]
        var pieces: [(range: NSRange, font: CTFont)] = []
        var offset = 0
        for character in text {
            let range = NSRange(location: offset, length: character.utf16.count)
            offset += range.length
            guard !character.isASCII else { continue }
            let drawn = chosen[character] ?? {
                let own = String(character)
                return [font, eastAsian].first { draws(own, with: $0) } ?? drawing(own, beside: font)
            }()
            chosen[character] = drawn
            if let last = pieces.last, NSMaxRange(last.range) == range.location, CFEqual(last.font, drawn) {
                pieces[pieces.count - 1].range.length += range.length
            } else {
                pieces.append((range, drawn))
            }
        }
        return pieces
    }

    public static func sharing(_ font: CTFont, fallbacksOf other: CTFont) -> CTFont {
        guard let cascade = CTFontCopyAttribute(other, kCTFontCascadeListAttribute) else { return font }
        let wanted = CTFontDescriptorCreateWithAttributes([kCTFontCascadeListAttribute: cascade] as CFDictionary)
        return CTFontCreateCopyWithAttributes(font, 0, nil, wanted)
    }

    private static func cached(_ key: String, _ build: () -> PlatformFont) -> PlatformFont {
        if let font = madeLock.withLock({ made[key] }) { return font }
        let font = build()
        madeLock.withLock { made[key] = font }
        return font
    }

    public static func serifName(for script: ChatScript, semibold: Bool) -> String {
        switch script {
        case .chinese: semibold ? chineseSerifSemibold : chineseSerifRegular
        case .japanese: semibold ? japaneseSerifSemibold : japaneseSerifRegular
        }
    }

    public static func familyExists(_ name: String) -> Bool {
        let descriptor = PlatformFontDescriptor(fontAttributes: [.family: name])
        return !descriptor.matchingFontDescriptors(withMandatoryKeys: [.family]).isEmpty
    }

    private static func build(size: CGFloat, semibold: Bool, choice: ChatFontChoice, script: ChatScript, styled: PlatformFontDescriptor?) -> PlatformFont {
        let weight: PlatformFont.Weight = semibold ? .semibold : .regular
        let system = PlatformFont.systemFont(ofSize: size, weight: weight)
        #if DEBUG && canImport(UIKit)
        if AnswerFontBench.systemFont { return system }
        #endif
        let systemDescriptor = styled ?? system.fontDescriptor
        var drawnSize = styled == nil ? size : 0
        let latin: PlatformFontDescriptor
        var cascade: [Any] = []
        switch choice {
        case .system:
            latin = systemDescriptor
        case .serif:
            _ = registered
            latin = systemDescriptor.withDesign(.serif) ?? systemDescriptor
            cascade.append(PlatformFontDescriptor(name: serifName(for: script, semibold: semibold), size: size))
        case let .family(name):
            if familyExists(name) {
                latin = PlatformFontDescriptor(fontAttributes: [.family: name, .traits: [PlatformFontDescriptor.TraitKey.weight: weight.rawValue]])
                drawnSize = size
            } else {
                latin = systemDescriptor
            }
        }
        cascade += systemCascade(for: system, script: script)
        let descriptor = latin.addingAttributes([.cascadeList: cascade])
        #if canImport(UIKit)
        return UIFont(descriptor: descriptor, size: drawnSize)
        #else
        return NSFont(descriptor: descriptor, size: drawnSize) ?? system
        #endif
    }

    private static func systemCascade(for system: PlatformFont, script: ChatScript) -> [Any] {
        (CTFontCopyDefaultCascadeListForLanguages(system as CTFont, [script.language] as CFArray) as? [CTFontDescriptor]) ?? []
    }
}

#if DEBUG
public enum AnswerFontBench {
    nonisolated(unsafe) public static var systemFont = false
}
#endif

struct ChatTextStyle {
    let style: Font.TextStyle
    let textSize: DynamicTypeSize
    let boldText: Bool

    init?(_ token: TypeToken, textSize: DynamicTypeSize, boldText: Bool) {
        guard let style = token.textStyle else { return nil }
        self.style = style
        self.textSize = textSize
        self.boldText = boldText
    }

    @MainActor
    func descriptor(semibold: Bool) -> PlatformFontDescriptor? {
        #if os(iOS)
        let traits = UITraitCollection { traits in
            traits.preferredContentSizeCategory = UIContentSizeCategory(textSize)
            traits.legibilityWeight = boldText ? .bold : .regular
        }
        let regular = UIFontDescriptor.preferredFontDescriptor(withTextStyle: TextScale.uiStyle(style), compatibleWith: traits)
        return semibold ? regular.withSymbolicTraits(.traitBold) : regular
        #else
        return nil
        #endif
    }
}

public struct ChatTypeface {
    let textSize: DynamicTypeSize
    let boldText: Bool
    let choice: ChatFontChoice

    @MainActor
    public func font(_ token: TypeToken, semibold: Bool = false, script: ChatScript = .chinese) -> CTFont {
        let size = token.size * TextScale.ratio(for: textSize, style: token.textStyle)
        guard let style = ChatTextStyle(token, textSize: textSize, boldText: boldText) else {
            return ChatFont.platform(size: size, semibold: semibold, choice: choice, script: script) as CTFont
        }
        return ChatFont.platform(size: size, semibold: semibold, choice: choice, script: script, following: style) as CTFont
    }
}

@propertyWrapper
public struct ChatFace: DynamicProperty {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.legibilityWeight) private var legibilityWeight
    @Environment(\.chatFont) private var choice

    public init() {}

    public var wrappedValue: ChatTypeface {
        ChatTypeface(textSize: dynamicTypeSize, boldText: legibilityWeight == .bold, choice: choice)
    }
}

struct ChatType: ViewModifier {
    let token: TypeToken
    let semibold: Bool
    let script: ChatScript
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ChatFace private var face

    func body(content: Content) -> some View {
        let ratio = TextScale.ratio(for: dynamicTypeSize, style: token.textStyle)
        content
            .font(Font(face.font(token, semibold: semibold, script: script)))
            .tracking(token.tracking)
            .typesettingLanguage(Locale.Language(identifier: ChatFont.fullWidthPunctuationTypesetting))
            .hmLineHeight(token.lineHeight.map { $0 * ratio })
    }
}

extension TypeToken {
    public static let chatCode: TypeToken = {
        let answer = DesignTokens.TypeScale.answer
        let size = answer.size * DesignTokens.Chat.answerCodeShare
        return TypeToken(size: size, weight: answer.weight, lineHeight: size * DesignTokens.Chat.answerCodeLine, face: answer.face, tracking: 0)
    }()

    public static func chatHeading(level: Int) -> TypeToken {
        let answer = DesignTokens.TypeScale.answer
        let step: CGFloat = switch level {
        case ...1: DesignTokens.Chat.answerTitleStep
        case 2: DesignTokens.Chat.answerSectionStep
        default: 0
        }
        let size = answer.size + step
        return TypeToken(size: size, weight: answer.weight, lineHeight: size * DesignTokens.Chat.answerHeadingLine, face: answer.face, tracking: answer.tracking)
    }
}

extension View {
    public func chatType(_ token: TypeToken, semibold: Bool = false, script: ChatScript = .chinese) -> some View {
        modifier(ChatType(token: token, semibold: semibold, script: script))
    }
}
