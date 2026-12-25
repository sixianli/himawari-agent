import Foundation

public struct TypedSecret: Equatable, Sendable {
    public enum Place: String, Sendable {
        case whole
        case inside
    }

    public let place: Place
    public let value: String

    public init(place: Place, value: String) {
        self.place = place
        self.value = value
    }

    public static func find(in message: String, cardWaiting: Bool = false) -> TypedSecret? {
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= TypedSecretRules.longestSentence else { return nil }
        if let named = named(in: text) { return TypedSecret(place: .inside, value: named) }
        let alone = Self.fullWidthEnd.removed(from: text)
        return isWhole(alone, cardWaiting: cardWaiting) ? TypedSecret(place: .whole, value: alone) : nil
    }

    public func rest(of message: String, standing: String) -> String {
        place == .whole ? "" : message.replacingOccurrences(of: value, with: standing)
    }

    private static let named = Rule(TypedSecretRules.named, ignoresCase: true)
    private static let told = Rule(TypedSecretRules.told, ignoresCase: true)
    private static let beside = Rule(TypedSecretRules.beside, ignoresCase: true)
    private static let passwordWord = Rule(TypedSecretRules.passwordWord, ignoresCase: true)
    private static let notAPassword = Rule(TypedSecretRules.notAPassword, ignoresCase: true)
    private static let fullWidthEnd = Rule(TypedSecretRules.fullWidthEnd)
    private static let sentenceEnd = Rule(TypedSecretRules.sentenceEnd)
    private static let trailingPunctuation = Rule(TypedSecretRules.trailingPunctuation)
    private static let opensWithLetter = Rule(TypedSecretRules.opensWithLetter)
    private static let emailAddress = Rule(TypedSecretRules.emailAddress)
    private static let printableAscii = Rule(TypedSecretRules.printableAscii)
    private static let letter = Rule(TypedSecretRules.letter)
    private static let digit = Rule(TypedSecretRules.digit)
    private static let symbol = Rule(TypedSecretRules.symbol)
    private static let wrappers: [Character: Character] = ["\"": "\"", "'": "'", "`": "`", "(": ")"]
    private static let placeholderStart = "["

    private static func named(in text: String) -> String? {
        for found in Self.named.matches(in: text) {
            if let plain = found.group(2), plain.utf16.count <= TypedSecretRules.longestPlainPassword { return plain }
            if let run = found.group(1), let value = saidAlone(run, before: found.after) { return value }
        }
        for found in told.matches(in: text) {
            if let run = found.group(1), let value = saidAlone(run, before: found.after) { return value }
        }
        for found in beside.matches(in: text) {
            guard let run = found.group(1) else { continue }
            let value = unwrapped(run)
            if isShaped(value) { return value }
        }
        return nil
    }

    private static func saidAlone(_ run: String, before after: String) -> String? {
        let value = unwrapped(run)
        if isShaped(value) { return value }
        return !opensWithLetter.found(in: after) && answersInAscii(value) ? value : nil
    }

    private static func isWhole(_ text: String, cardWaiting: Bool) -> Bool {
        if isShaped(text), isShaped(sentenceEnd.removed(from: text)) { return true }
        return cardWaiting && answersInAscii(text)
    }

    private static func isShaped(_ text: String) -> Bool {
        guard (TypedSecretRules.shortestShaped...TypedSecretRules.longestSecret).contains(text.utf16.count),
              couldBePassword(text), !emailAddress.found(in: text)
        else { return false }
        let hasLetter = letter.found(in: text)
        let hasDigit = digit.found(in: text)
        return (hasLetter && hasDigit) || ((hasLetter || hasDigit) && symbol.found(in: text))
    }

    private static func answersInAscii(_ text: String) -> Bool {
        (TypedSecretRules.shortestAnswer...TypedSecretRules.longestSecret).contains(text.utf16.count)
            && couldBePassword(text)
            && !text.allSatisfy { $0 == "*" }
            && !passwordWord.found(in: text)
            && !emailAddress.found(in: text)
    }

    private static func couldBePassword(_ text: String) -> Bool {
        printableAscii.found(in: text) && !text.hasPrefix(placeholderStart) && !notAPassword.found(in: text)
    }

    private static func unwrapped(_ run: String) -> String {
        let bare = trailingPunctuation.removed(from: run)
        guard let first = bare.first, let closing = wrappers[first], run.dropFirst(bare.count).contains(closing) else { return bare }
        return String(bare.dropFirst())
    }
}

private struct Rule: Sendable {
    struct Found {
        let match: NSTextCheckingResult
        let text: NSString

        var after: String { text.substring(from: NSMaxRange(match.range)) }

        func group(_ index: Int) -> String? {
            let range = match.range(at: index)
            return range.location == NSNotFound ? nil : text.substring(with: range)
        }
    }

    private let expression: NSRegularExpression?

    init(_ pattern: String, ignoresCase: Bool = false) {
        expression = try? NSRegularExpression(pattern: pattern, options: ignoresCase ? [.caseInsensitive] : [])
        assert(expression != nil, pattern)
    }

    func matches(in text: String) -> [Found] {
        let whole = text as NSString
        return (expression?.matches(in: text, range: NSRange(location: 0, length: whole.length)) ?? []).map { Found(match: $0, text: whole) }
    }

    func found(in text: String) -> Bool {
        expression?.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)) != nil
    }

    func removed(from text: String) -> String {
        expression?.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: text.utf16.count), withTemplate: "") ?? text
    }
}
