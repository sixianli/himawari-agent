import CoreFoundation
import Foundation
import NaturalLanguage
import Testing

struct WordProbeTests {
    private let samples = ["菠萝", "这周的水果：菠萝", "•\t菠萝\n", "我想吃菠萝和桃子", "这周的水果：\n•\t菠萝\n•\t桃子\n•\t香蕉"]

    @Test func printHowEachTokenizerSplitsChineseWords() {
        for sample in samples {
            let nl = NLTokenizer(unit: .word)
            nl.string = sample
            let nlWords = nl.tokens(for: sample.startIndex..<sample.endIndex).map { String(sample[$0]) }
            let nlZh = NLTokenizer(unit: .word)
            nlZh.string = sample
            nlZh.setLanguage(.simplifiedChinese)
            let nlZhWords = nlZh.tokens(for: sample.startIndex..<sample.endIndex).map { String(sample[$0]) }
            var byWords: [String] = []
            sample.enumerateSubstrings(in: sample.startIndex..<sample.endIndex, options: .byWords) { word, _, _, _ in byWords.append(word ?? "") }
            let ns = sample as NSString
            let best = CFStringTokenizerCopyBestStringLanguage(sample as CFString, CFRange(location: 0, length: ns.length)).map { $0 as String } ?? "nil"
            var cf: [String] = []
            for locale in ["zh-Hans", "zh_CN", best] {
                let tokenizer = CFStringTokenizerCreate(kCFAllocatorDefault, sample as CFString, CFRange(location: 0, length: ns.length), kCFStringTokenizerUnitWordBoundary, NSLocale(localeIdentifier: locale) as CFLocale)
                var words: [String] = []
                while !CFStringTokenizerAdvanceToNextToken(tokenizer).isEmpty {
                    let r = CFStringTokenizerGetCurrentTokenRange(tokenizer)
                    words.append(ns.substring(with: NSRange(location: r.location, length: r.length)))
                }
                cf.append("\(locale)=\(words)")
            }
            print("WORDPROBE sample=\(sample.debugDescription) best=\(best) nl=\(nlWords) nlZh=\(nlZhWords) byWords=\(byWords) cf=\(cf)")
        }
    }
}
