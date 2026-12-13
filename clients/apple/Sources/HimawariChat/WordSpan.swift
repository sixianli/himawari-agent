import CoreFoundation
import Foundation

enum WordSpan {
    static func around(_ offset: Int, in text: NSString) -> NSRange? {
        guard offset >= 0, offset < text.length else { return nil }
        let paragraph = text.paragraphRange(for: NSRange(location: offset, length: 0))
        let tokenizer = CFStringTokenizerCreate(
            kCFAllocatorDefault,
            text as CFString,
            CFRange(location: paragraph.location, length: paragraph.length),
            kCFStringTokenizerUnitWordBoundary,
            locale(for: text.substring(with: paragraph))
        )
        guard !CFStringTokenizerGoToTokenAtIndex(tokenizer, offset).isEmpty else { return nil }
        let word = CFStringTokenizerGetCurrentTokenRange(tokenizer)
        guard word.location != kCFNotFound, word.length > 0 else { return nil }
        return NSRange(location: word.location, length: word.length)
    }

    private static let kana: ClosedRange<UInt32> = 0x3040...0x30FF

    private static func locale(for paragraph: String) -> CFLocale {
        let scalars = paragraph.unicodeScalars
        if scalars.contains(where: { kana.contains($0.value) }) { return NSLocale(localeIdentifier: "ja") as CFLocale }
        if scalars.contains(where: { $0.properties.isIdeographic }) { return NSLocale(localeIdentifier: "zh-Hans") as CFLocale }
        return CFLocaleCopyCurrent()
    }
}
