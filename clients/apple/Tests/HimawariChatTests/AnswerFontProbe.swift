#if os(iOS)
import CoreText
import HimawariDesign
import SwiftUI
import Testing
import UIKit
@testable import HimawariChat

@MainActor
struct AnswerFontProbe {
    private func ctWidth(_ text: String, language: String?) -> Double {
        let font = AnswerFont.make(size: 17, semibold: false)
        var attributes: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font]
        if let language { attributes[NSAttributedString.Key(kCTLanguageAttributeName as String)] = language }
        return CTLineGetTypographicBounds(CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes)), nil, nil, nil)
    }

    private func swiftUIWidth<V: View>(_ view: V, locale: String?) -> Double {
        let host: UIHostingController<AnyView>
        if let locale {
            host = UIHostingController(rootView: AnyView(view.fixedSize().environment(\.locale, Locale(identifier: locale))))
        } else {
            host = UIHostingController(rootView: AnyView(view.fixedSize()))
        }
        return host.sizeThatFits(in: CGSize(width: 2000, height: 2000)).width
    }

    @Test func probe() {
        let samples = ["价价价", "价。价", "价、价", "价，价", "价：价", "了。票务、住宿"]
        print("FONTPROBE preferred=\(Locale.preferredLanguages) current=\(Locale.current.identifier)")
        for language in [nil, "en", "ja", "zh-Hans", "zh-Hant"] as [String?] {
            print("FONTPROBE ct lang=\(language ?? "none") " + samples.map { "\($0)=\(String(format: "%.2f", ctWidth($0, language: language)))" }.joined(separator: " "))
        }
        for locale in [nil, "en", "ja-JP", "zh-Hans-CN", "zh-Hans-JP"] as [String?] {
            print("FONTPROBE text locale=\(locale ?? "none") " + samples.map { "\($0)=\(String(format: "%.2f", swiftUIWidth(Text($0).answerType(DesignTokens.TypeScale.answer), locale: locale)))" }.joined(separator: " "))
            print("FONTPROBE answer locale=\(locale ?? "none") " + samples.map { "\($0)=\(String(format: "%.2f", swiftUIWidth(AnswerText(text: $0), locale: locale)))" }.joined(separator: " "))
            print("FONTPROBE plainfont locale=\(locale ?? "none") " + samples.map { "\($0)=\(String(format: "%.2f", swiftUIWidth(Text($0).font(Font(AnswerFont.make(size: 17, semibold: false))), locale: locale)))" }.joined(separator: " "))
            print("FONTPROBE noto locale=\(locale ?? "none") " + samples.map { "\($0)=\(String(format: "%.2f", swiftUIWidth(Text($0).font(.custom(AnswerFont.chineseRegular, fixedSize: 17)), locale: locale)))" }.joined(separator: " "))
        }
        let label = UILabel()
        label.font = AnswerFont.make(size: 17, semibold: false) as UIFont
        for sample in samples {
            label.text = sample
            print("FONTPROBE uilabel \(sample)=\(String(format: "%.2f", label.sizeThatFits(CGSize(width: 2000, height: 2000)).width))")
        }
    }
}
#endif
