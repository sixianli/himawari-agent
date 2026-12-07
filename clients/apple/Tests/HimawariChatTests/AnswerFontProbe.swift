#if os(iOS)
import CoreText
import HimawariDesign
import SwiftUI
import Testing
import UIKit
@testable import HimawariChat

@MainActor
struct AnswerFontProbe {
    private func ctWidth(_ text: String, font: CTFont, language: String?) -> Double {
        var attributes: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font]
        if let language { attributes[NSAttributedString.Key(kCTLanguageAttributeName as String)] = language }
        return CTLineGetTypographicBounds(CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes)), nil, nil, nil)
    }

    private func withFeatures(_ font: CTFont, _ features: [[String: Any]]) -> CTFont {
        let descriptor = CTFontDescriptorCreateCopyWithAttributes(CTFontCopyFontDescriptor(font), [kCTFontFeatureSettingsAttribute: features] as CFDictionary)
        return CTFontCreateCopyWithAttributes(font, 0, nil, descriptor)
    }

    private func swiftUIWidth<V: View>(_ view: V) -> Double {
        UIHostingController(rootView: AnyView(view.fixedSize())).sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
    }

    private let samples = ["价价价", "价。价", "价、价", "价，价", "价：价", "价。」价", "价。", "价「价」价", "价（价）价"]

    private func row(_ name: String, _ measure: (String) -> Double) {
        print("FONTPROBE \(name) " + samples.map { "\($0)=\(String(format: "%.2f", measure($0)))" }.joined(separator: " "))
    }

    @Test func probe() {
        _ = AnswerFont.registered
        let answer = AnswerFont.make(size: 17, semibold: false)
        let noto = CTFontCreateWithName(AnswerFont.chineseRegular as CFString, 17, nil)
        let fonts: [(String, CTFont)] = [
            ("answer", answer),
            ("noto", noto),
            ("pingfang", CTFontCreateWithName("PingFangSC-Regular" as CFString, 17, nil)),
            ("songti", CTFontCreateWithName("STSongti-SC-Regular" as CFString, 17, nil)),
            ("hiraginoMincho", CTFontCreateWithName("HiraMinProN-W3" as CFString, 17, nil)),
            ("noto+halt", withFeatures(noto, [[kCTFontOpenTypeFeatureTag as String: "halt", kCTFontOpenTypeFeatureValue as String: 1]])),
            ("noto+fwid", withFeatures(noto, [[kCTFontOpenTypeFeatureTag as String: "fwid", kCTFontOpenTypeFeatureValue as String: 1]])),
            ("noto+spacing0", withFeatures(noto, [[kCTFontFeatureTypeIdentifierKey as String: 22, kCTFontFeatureSelectorIdentifierKey as String: 0]])),
            ("noto+spacing1", withFeatures(noto, [[kCTFontFeatureTypeIdentifierKey as String: 22, kCTFontFeatureSelectorIdentifierKey as String: 1]])),
            ("noto+spacing7", withFeatures(noto, [[kCTFontFeatureTypeIdentifierKey as String: 22, kCTFontFeatureSelectorIdentifierKey as String: 7]])),
            ("answer+halt", withFeatures(answer, [[kCTFontOpenTypeFeatureTag as String: "halt", kCTFontOpenTypeFeatureValue as String: 1]])),
        ]
        for (name, font) in fonts {
            print("FONTPROBE postscript \(name)=\(CTFontCopyPostScriptName(font))")
            for language in [nil, "zh-Hans", "ja"] as [String?] {
                row("ct \(name) lang=\(language ?? "none")") { ctWidth($0, font: font, language: language) }
            }
        }
        for language in ["zh-Hans", "ja", "en"] {
            row("swiftui answerType typesetting=\(language)") { swiftUIWidth(Text($0).answerType(DesignTokens.TypeScale.answer).typesettingLanguage(Locale.Language(identifier: language))) }
            row("swiftui system typesetting=\(language)") { swiftUIWidth(Text($0).font(.system(size: 17)).typesettingLanguage(Locale.Language(identifier: language))) }
        }
        let attributed = { (text: String, language: String) -> Double in
            var string = AttributedString(text)
            string.languageIdentifier = language
            return self.swiftUIWidth(Text(string).answerType(DesignTokens.TypeScale.answer))
        }
        row("swiftui attributed languageIdentifier=zh-Hans") { attributed($0, "zh-Hans") }
    }
}
#endif
