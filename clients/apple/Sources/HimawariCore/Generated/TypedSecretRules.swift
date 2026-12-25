enum TypedSecretRules {
    static let named = "(?:(?<![A-Za-z0-9_])(?:PIN\\s?码|PIN\\s?碼|password|passwd|pwd)|(?:密码|密碼|口令|安全码|安全碼|授权码|授權碼|パスワード|暗証番号|비밀번호|암호|비번))[\"'”’」*_`]*\\s*(?:(?:是|为|為|は|는|은|改成|改为|改為|设为|設為|换成|換成)|is(?![A-Za-z]))?\\s*[:：=＝]\\s*[“‘「]?(?:([\\x21-\\x7e]+)|([^\\x00-\\x7f\\s，；。！？、：…（）【】「」“”‘’][^,;\\s，；。！？、：…（）【】「」“”‘’]*))"
    static let told = "(?:(?<![A-Za-z0-9_])(?:PIN\\s?码|PIN\\s?碼|password|passwd|pwd)|(?:密码|密碼|口令|安全码|安全碼|授权码|授權碼|パスワード|暗証番号|비밀번호|암호|비번))[\"'”’」*_`]*\\s*(?:是|为|為|は|는|은|改成|改为|改為|设为|設為|换成|換成)\\s*[“‘「]?([\\x21-\\x7e]+)"
    static let beside = "(?:(?:(?<![A-Za-z0-9_])(?:PIN\\s?码|PIN\\s?碼|password|passwd|pwd)|(?:密码|密碼|口令|安全码|安全碼|授权码|授權碼|パスワード|暗証番号|비밀번호|암호|비번))[\"'”’」*_`]*(?:\\s+(?:is|are|was))?\\s+|(?<!\\[)(?:密码|密碼|口令|安全码|安全碼|授权码|授權碼|パスワード|暗証番号|비밀번호|암호|비번))[“‘「]?([\\x21-\\x7e]+)"
    static let passwordWord = "密码|密碼|口令|安全码|安全碼|授权码|授權碼|パスワード|暗証番号|비밀번호|암호|비번|PIN\\s?码|PIN\\s?碼|password|passwd|pwd"
    static let notAPassword = "^(?:[0-9]{4}[-/.][0-9]{1,2}[-/.][0-9]{1,2}(?:[T.0-9:+\\-Z]*)|[0-9]{1,2}[-/.][0-9]{1,2}[-/.][0-9]{2,4}|v?[0-9]+(?:\\.[0-9]+)+|https?:\\/\\/\\S*|\\/\\S*|[0-9]?[<>]\\S*)\\z"
    static let fullWidthEnd = "[。，、；！？]+\\z"
    static let sentenceEnd = "[.!?]+\\z"
    static let trailingPunctuation = "[.,;:)\"'`>]+\\z"
    static let opensWithLetter = "^\\p{L}"
    static let emailAddress = "^[^@\\s]+@[^@\\s]+\\.[A-Za-z]{2,}\\z"
    static let printableAscii = "^[\\x21-\\x7e]+\\z"
    static let letter = "[A-Za-z]"
    static let digit = "[0-9]"
    static let symbol = "[!@#$%^&*~+=?]"
    static let longestSentence = 200
    static let longestPlainPassword = 8
    static let longestSecret = 128
    static let shortestShaped = 6
    static let shortestAnswer = 4
}
