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
struct ChatFontTests {
    private func fontName(for text: String, semibold: Bool = false, choice: ChatFontChoice = .system, script: ChatScript = .chinese) -> String {
        let font = ChatFont.make(size: 17, semibold: semibold, choice: choice, script: script)
        let used = CTFontCreateForString(font, text as CFString, CFRange(location: 0, length: (text as NSString).length))
        return CTFontCopyPostScriptName(used) as String
    }

    @Test func bundledSerifFontsRegister() {
        #expect(ChatFont.registered)
    }

    @Test func theDefaultIsTheSystemFontInEveryLanguage() {
        #expect(ChatFontChoice(stored: nil) == .system)
        #expect(!fontName(for: "HTTP").contains("NewYork"))
        #expect(fontName(for: "价") != ChatFont.chineseSerifRegular)
        #expect(fontName(for: "直", script: .japanese) != ChatFont.japaneseSerifRegular)
    }

    @Test func theSystemFontDrawsJapaneseKanjiWithAJapaneseFontAndChineseWithAChineseFont() {
        let chinese = fontName(for: "直骨", script: .chinese)
        let japanese = fontName(for: "直骨", script: .japanese)
        #expect(chinese != japanese, "Chinese \(chinese), Japanese \(japanese)")
        #expect(chinese.contains("PingFang"), "Chinese is drawn with \(chinese)")
        #expect(japanese.contains("Hira"), "Japanese is drawn with \(japanese)")
    }

    @Test func serifUsesNewYorkAndTheBundledSerifForEachLanguage() {
        #expect(fontName(for: "HTTP", choice: .serif).contains("NewYork"))
        #expect(fontName(for: "价", choice: .serif) == ChatFont.chineseSerifRegular)
        #expect(fontName(for: "价", semibold: true, choice: .serif) == ChatFont.chineseSerifSemibold)
        #expect(fontName(for: "直", choice: .serif, script: .japanese) == ChatFont.japaneseSerifRegular)
        #expect(fontName(for: "直", semibold: true, choice: .serif, script: .japanese) == ChatFont.japaneseSerifSemibold)
        #expect(fontName(for: "の", choice: .serif, script: .japanese) == ChatFont.japaneseSerifRegular)
    }

    @Test func aCharacterOutsideTheBundledSetStillDraws() {
        let name = fontName(for: "喆", choice: .serif)
        #expect(!name.isEmpty)
        #expect(name != ChatFont.chineseSerifRegular)
    }

    @Test func anInstalledFamilyDrawsLatinAndTheSystemFillsInChineseAndJapanese() {
        #expect(ChatFont.familyExists("Georgia"))
        #expect(fontName(for: "HTTP", choice: .family("Georgia")).contains("Georgia"))
        #expect(fontName(for: "价", choice: .family("Georgia")).contains("PingFang"))
        #expect(fontName(for: "直", choice: .family("Georgia"), script: .japanese).contains("Hira"))
    }

    @Test func aFamilyThatIsGoneFallsBackToTheSystemFont() {
        #expect(!ChatFont.familyExists("No Such Family Himawari"))
        #expect(fontName(for: "HTTP", choice: .family("No Such Family Himawari")) == fontName(for: "HTTP"))
    }

    @Test(arguments: [
        ("明天下午三点开始下雨。", ChatScript.chinese),
        ("雨を避けるなら、14時半に出発します。", .japanese),
        ("カレー", .japanese),
        ("Book the 9:30 train.", .chinese),
        ("東京駅", .chinese),
        ("面包店在青葉ベーカリー南口店隔壁，烤箱坏了一个，师傅还没来修", .chinese),
    ])
    func kanaMakesAParagraphJapanese(_ text: String, _ script: ChatScript) {
        #expect(ChatScript.of(text) == script)
    }

    @Test func theFontChoiceSurvivesStorage() {
        for choice in [ChatFontChoice.system, .serif, .family("Avenir Next")] {
            #expect(ChatFontChoice(stored: choice.stored) == choice)
        }
        #expect(ChatFontChoice(stored: "family:") == .system)
        #expect(ChatFontChoice(stored: "something else") == .system)
    }

    private func width(of text: String, typesetting language: String, choice: ChatFontChoice) -> Double {
        let view = Text(verbatim: text)
            .chatType(DesignTokens.TypeScale.answer)
            .typesettingLanguage(Locale.Language(identifier: language))
            .environment(\.chatFont, choice)
            .fixedSize()
        #if canImport(UIKit)
        return UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
        #else
        return NSHostingController(rootView: view).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
        #endif
    }

    @Test(arguments: ["en", "ja", "zh-Hans", "zh-Hant"], ["。", "、", "，", "：", "；", "！", "？"])
    func chinesePunctuationBetweenCharactersTakesOneCharacterWhateverLanguageThePhoneTypesetsIn(_ language: String, _ mark: String) {
        for choice in [ChatFontChoice.system, .serif] {
            let one = width(of: "价价价", typesetting: language, choice: choice) / 3
            let measured = width(of: "价\(mark)价", typesetting: language, choice: choice) - 2 * one
            #expect(abs(measured - one) < 0.5, "\(mark) takes \(measured) points where one Chinese character takes \(one) when the phone typesets in \(language) with \(choice)")
        }
    }

    @Test(arguments: ["en", "ja", "zh-Hans"])
    func englishInAnAnswerKeepsItsWidthWhateverLanguageThePhoneTypesetsIn(_ language: String) {
        let sentence = "Book the 9:30 train, then (maybe) lunch."
        #expect(abs(width(of: sentence, typesetting: language, choice: .system) - width(of: sentence, typesetting: "en", choice: .system)) < 0.5)
    }

    private func width(ofOwnerWords text: String) -> Double {
        let view = ChatWords(text, DesignTokens.TypeScale.bubble).fixedSize()
        #if canImport(UIKit)
        return UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
        #else
        return NSHostingController(rootView: view).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
        #endif
    }

    @Test func yourOwnWordsShareTheBlankBetweenMarksAndStandAQuarterFromEnglish() {
        let one = width(ofOwnerWords: "价价价价") / 4
        #expect(abs(width(ofOwnerWords: "价，「价") - 3.5 * one) < 1)
        let latin = width(ofOwnerWords: "Mac")
        let apart = 2 * one + latin + 0.5 * Double(DesignTokens.TypeScale.bubble.size)
        #expect(abs(width(ofOwnerWords: "价Mac价") - apart) < 1)
        #expect(abs(width(ofOwnerWords: "价 Mac 价") - apart) < 1)
    }
}
