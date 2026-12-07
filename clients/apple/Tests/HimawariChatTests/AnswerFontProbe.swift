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
        for mark in ["（", "）", "「", "。", "：", "—", "…", "“"] {
            let used = CTFontCreateForString(answer, mark as CFString, CFRange(location: 0, length: 1))
            print("FONTPROBE drawnby \(mark)=\(CTFontCopyPostScriptName(used))")
        }
        for language in [nil, "zh-Hans", "ja", "en"] as [String?] {
            row("ct fixedanswer lang=\(language ?? "none")") { ctWidth($0, font: answer, language: language) }
        }
        for language in ["zh-Hans", "ja", "en"] {
            row("swiftui fixed answerType outer=\(language)") { swiftUIWidth(Text($0).answerType(DesignTokens.TypeScale.answer).typesettingLanguage(Locale.Language(identifier: language))) }
            row("swiftui system outer=\(language)") { swiftUIWidth(Text($0).font(.system(size: 17)).typesettingLanguage(Locale.Language(identifier: language))) }
        }
        let english = "The quick brown fox jumps over the lazy dog while reading internationalization documentation carefully."
        for language in ["en", "zh-Hans"] {
            let host = UIHostingController(rootView: AnyView(Text(english).font(Font(answer)).typesettingLanguage(Locale.Language(identifier: language)).frame(width: 200).fixedSize(horizontal: false, vertical: true)))
            print("FONTPROBE englishwrap \(language) height=\(host.sizeThatFits(in: CGSize(width: 200, height: 2000)).height)")
        }
    }
}
#endif
