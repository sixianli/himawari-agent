import CoreText
import Foundation
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif
import Testing
@testable import HimawariChat

@MainActor
struct AnswerFontTests {
    private func fontName(for text: String, semibold: Bool) -> String {
        let font = AnswerFont.make(size: 17, semibold: semibold)
        let used = CTFontCreateForString(font, text as CFString, CFRange(location: 0, length: (text as NSString).length))
        return CTFontCopyPostScriptName(used) as String
    }

    @Test func bundledSongStyleFontsRegister() {
        #expect(AnswerFont.registered)
    }

    @Test func chineseUsesTheBundledSerifAndLatinUsesNewYork() {
        #expect(fontName(for: "价", semibold: false) == AnswerFont.chineseRegular)
        #expect(fontName(for: "价", semibold: true) == AnswerFont.chineseSemibold)
        #expect(fontName(for: "HTTP", semibold: false).contains("NewYork"))
    }

    @Test func aCharacterOutsideTheBundledSetStillDraws() {
        let name = fontName(for: "喆", semibold: false)
        #expect(!name.isEmpty)
        #expect(name != AnswerFont.chineseRegular)
    }

    private func width(of text: String, typesetting language: String) -> Double {
        let view = Text(verbatim: text)
            .answerType(DesignTokens.TypeScale.answer)
            .typesettingLanguage(Locale.Language(identifier: language))
            .fixedSize()
        #if canImport(UIKit)
        return UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
        #else
        return NSHostingController(rootView: view).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
        #endif
    }

    @Test(arguments: ["en", "ja", "zh-Hans", "zh-Hant"], ["。", "、", "，", "：", "；", "！", "？"])
    func chinesePunctuationBetweenCharactersTakesOneCharacterWhateverLanguageThePhoneTypesetsIn(_ language: String, _ mark: String) {
        #expect(fontName(for: mark, semibold: false) == AnswerFont.chineseRegular, "\(mark) is drawn with \(fontName(for: mark, semibold: false))")
        let one = width(of: "价价价", typesetting: language) / 3
        let measured = width(of: "价\(mark)价", typesetting: language) - 2 * one
        #expect(abs(measured - one) < 0.5, "\(mark) takes \(measured) points where one Chinese character takes \(one) when the phone typesets in \(language)")
    }

    @Test(arguments: ["en", "ja", "zh-Hans"])
    func englishInAnAnswerKeepsItsWidthWhateverLanguageThePhoneTypesetsIn(_ language: String) {
        let sentence = "Book the 9:30 train, then (maybe) lunch."
        #expect(abs(width(of: sentence, typesetting: language) - width(of: sentence, typesetting: "en")) < 0.5)
    }
}
