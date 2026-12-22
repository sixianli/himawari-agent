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
        text.unicodeScalars.contains(where: isKana) ? .japanese : .chinese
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
        let key = "\(size)|\(semibold)|\(choice.stored)|\(script.rawValue)"
        if let font = madeLock.withLock({ made[key] }) { return font }
        #if DEBUG
        let began = FontExperiment.now()
        defer { FontExperiment.log("font \(key) ms=\(Int((FontExperiment.now() - began) * 10000)) x0.1") }
        #endif
        let font = build(size: size, semibold: semibold, choice: choice, script: script)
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

    private static func build(size: CGFloat, semibold: Bool, choice: ChatFontChoice, script: ChatScript) -> PlatformFont {
        let weight: PlatformFont.Weight = semibold ? .semibold : .regular
        let system = PlatformFont.systemFont(ofSize: size, weight: weight)
        #if DEBUG && canImport(UIKit)
        if AnswerFontBench.systemFont || FontExperiment.plainFonts { return system }
        #endif
        let latin: PlatformFontDescriptor
        var cascade: [Any] = []
        switch choice {
        case .system:
            latin = system.fontDescriptor
        case .serif:
            _ = registered
            latin = system.fontDescriptor.withDesign(.serif) ?? system.fontDescriptor
            cascade.append(PlatformFontDescriptor(name: serifName(for: script, semibold: semibold), size: size))
        case let .family(name):
            if familyExists(name) {
                latin = PlatformFontDescriptor(fontAttributes: [.family: name, .traits: [PlatformFontDescriptor.TraitKey.weight: weight.rawValue]])
            } else {
                latin = system.fontDescriptor
            }
        }
        cascade += systemCascade(for: system, script: script)
        let descriptor = latin.addingAttributes([.cascadeList: cascade])
        #if canImport(UIKit)
        return UIFont(descriptor: descriptor, size: size)
        #else
        return NSFont(descriptor: descriptor, size: size) ?? system
        #endif
    }

    #if DEBUG
    nonisolated(unsafe) private static var cascades: [String: [Any]] = [:]
    #endif

    fileprivate static func systemCascade(for system: PlatformFont, script: ChatScript) -> [Any] {
        #if DEBUG
        if FontExperiment.cachesCascade {
            let key = "\(script.rawValue)|\(system.fontName)"
            if let known = madeLock.withLock({ cascades[key] }) { return known }
            let fresh: [Any] = (CTFontCopyDefaultCascadeListForLanguages(system as CTFont, [script.language] as CFArray) as? [CTFontDescriptor]) ?? []
            madeLock.withLock { cascades[key] = fresh }
            return fresh
        }
        #endif
        return defaultCascade(for: system, script: script)
    }

    private static func defaultCascade(for system: PlatformFont, script: ChatScript) -> [Any] {
        (CTFontCopyDefaultCascadeListForLanguages(system as CTFont, [script.language] as CFArray) as? [CTFontDescriptor]) ?? []
    }
}

#if DEBUG
public enum AnswerFontBench {
    nonisolated(unsafe) public static var systemFont = false
}
#endif

#if DEBUG
public struct OwnerFontExperiment: ViewModifier {
    let token: TypeToken
    let script: ChatScript
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    public init(token: TypeToken, script: ChatScript) {
        self.token = token
        self.script = script
    }

    public func body(content: Content) -> some View {
        let ratio = TextScale.ratio(for: dynamicTypeSize, style: .body)
        let line = token.lineHeight.map { $0 * ratio }
        let typesetting = Locale.Language(identifier: ChatFont.fullWidthPunctuationTypesetting)
        switch FontExperiment.variant {
        case "styled":
            content.font(Font(styled as CTFont)).tracking(token.tracking).typesettingLanguage(typesetting).hmLineHeight(line)
        case "stylelang":
            content.font(.system(.body)).tracking(token.tracking).typesettingLanguage(typesetting).hmLineHeight(line)
        case "stylelocale":
            content.font(.system(.body)).tracking(token.tracking).typesettingLanguage(typesetting).hmLineHeight(line).environment(\.locale, Locale(identifier: script.language))
        case "owner":
            content.hmType(token)
        default:
            content.chatType(token, script: script)
        }
    }

    private var styled: PlatformFont {
        #if os(iOS)
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize))
        let body = UIFontDescriptor.preferredFontDescriptor(withTextStyle: .body, compatibleWith: traits)
        let cascade = ChatFont.systemCascade(for: UIFont(descriptor: body, size: 0), script: script)
        return UIFont(descriptor: body.addingAttributes([.cascadeList: cascade]), size: 0)
        #else
        return PlatformFont.systemFont(ofSize: token.size)
        #endif
    }
}
#endif

struct ChatType: ViewModifier {
    let token: TypeToken
    let semibold: Bool
    let script: ChatScript
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.chatFont) private var choice

    func body(content: Content) -> some View {
        let ratio = TextScale.ratio(for: dynamicTypeSize, style: .body)
        content
            .font(Font(ChatFont.make(size: token.size * ratio, semibold: semibold, choice: choice, script: script)))
            .tracking(token.tracking)
            .typesettingLanguage(Locale.Language(identifier: ChatFont.fullWidthPunctuationTypesetting))
            .hmLineHeight(token.lineHeight.map { $0 * ratio })
    }
}

extension View {
    public func chatType(_ token: TypeToken, semibold: Bool = false, script: ChatScript = .chinese) -> some View {
        modifier(ChatType(token: token, semibold: semibold, script: script))
    }
}
