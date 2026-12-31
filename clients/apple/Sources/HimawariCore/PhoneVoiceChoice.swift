import Foundation

public struct InstalledVoice: Sendable, Equatable {
    public let id: String
    public let language: String
    public let quality: Int

    public init(id: String, language: String, quality: Int) {
        self.id = id
        self.language = language
        self.quality = quality
    }
}

public enum PhoneVoiceChoice {
    private static let dialectMark = "-u-"

    public static func best(for preferred: String, usual: String?, among installed: [InstalledVoice]) -> InstalledVoice? {
        let wanted = language(preferred)
        let same = installed.filter { voice in
            let spoken = language(voice.language)
            return spoken.languageCode == wanted.languageCode && spoken.script == wanted.script
        }
        let everyday = same.filter { !$0.language.contains(dialectMark) }
        let known = everyday.isEmpty ? same : everyday
        let near = [wanted.region, home(of: wanted)].lazy
            .map { region in known.filter { language($0.language).region == region } }
            .first { !$0.isEmpty } ?? known
        guard let top = near.map(\.quality).max() else { return nil }
        let best = near.filter { $0.quality == top }
        return best.first { $0.id == usual } ?? best.min { $0.id < $1.id }
    }

    private static func language(_ tag: String) -> Locale.Language {
        Locale.Language(identifier: Locale.Language(identifier: tag).maximalIdentifier)
    }

    private static func home(of wanted: Locale.Language) -> Locale.Region? {
        language([wanted.languageCode?.identifier, wanted.script?.identifier].compactMap { $0 }.joined(separator: "-")).region
    }
}
