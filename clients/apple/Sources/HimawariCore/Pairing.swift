import Foundation

public enum PairingRequestLimits {
    public static let deviceNameScalars = 64

    static func hidden(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .control, .format, .lineSeparator, .paragraphSeparator: return true
        default: return false
        }
    }

    public static func deviceName(_ raw: String, fallback: String = "iPhone") -> String {
        let printable = String(String.UnicodeScalarView(raw.unicodeScalars.filter { !Self.hidden($0) }))
        var name = ""
        for character in printable.trimmingCharacters(in: .whitespacesAndNewlines) {
            guard name.unicodeScalars.count + character.unicodeScalars.count <= deviceNameScalars else { break }
            name.append(character)
        }
        name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? fallback : name
    }
}
