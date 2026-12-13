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
            locale(for: text)
        )
        guard !CFStringTokenizerGoToTokenAtIndex(tokenizer, offset).isEmpty else { return nil }
        let word = CFStringTokenizerGetCurrentTokenRange(tokenizer)
        guard word.location != kCFNotFound, word.length > 0 else { return nil }
        return NSRange(location: word.location, length: word.length)
    }

    private static func locale(for text: NSString) -> CFLocale {
        let sample = CFRange(location: 0, length: min(text.length, 2_000))
        guard let language = CFStringTokenizerCopyBestStringLanguage(text as CFString, sample) else { return CFLocaleCopyCurrent() }
        return CFLocaleCreate(kCFAllocatorDefault, language) ?? CFLocaleCopyCurrent()
    }
}
