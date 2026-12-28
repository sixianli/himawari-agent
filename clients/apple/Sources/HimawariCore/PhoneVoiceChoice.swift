import Foundation

public enum PhoneVoiceChoice {
    public static func tag(spoken: String?, preferred: [String]) -> String {
        guard let spoken else { return preferred.first ?? Locale.current.identifier }
        return preferred.first { language($0) == language(spoken) } ?? spoken
    }

    private static func language(_ tag: String) -> String {
        String(tag.prefix { $0 != "-" && $0 != "_" }).lowercased()
    }
}
