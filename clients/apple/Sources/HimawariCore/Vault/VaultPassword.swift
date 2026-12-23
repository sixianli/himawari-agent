import Foundation

public enum VaultPassword {
    public static let shortest = 8
    static let groups = 3
    static let groupLength = 6
    private static let lowercase = Array("abcdefghijkmnopqrstuvwxyz")
    private static let uppercase = Array("ABCDEFGHJKLMNPQRSTUVWXYZ")
    private static let digits = Array("23456789")

    public static func make(maximumLength: Int?) -> String? {
        let full = groups * groupLength + groups - 1
        let length = min(full, maximumLength ?? full)
        guard length >= shortest else { return nil }
        let dashes = Set(stride(from: groupLength, to: length - 1, by: groupLength + 1))
        var letters = (0 ..< length - dashes.count).map { _ in lowercase.randomElement()! }
        let places = Array(letters.indices.shuffled().prefix(2))
        letters[places[0]] = uppercase.randomElement()!
        letters[places[1]] = digits.randomElement()!
        var next = letters.makeIterator()
        return String((0 ..< length).compactMap { dashes.contains($0) ? "-" : next.next() })
    }
}

extension VaultNewLogin {
    func values(for origin: String) throws -> VaultItemValues {
        guard let password = VaultPassword.make(maximumLength: maximumLength) else { throw VaultSessionError.invalidValue }
        return VaultItemValues(name: name, kind: .login, origins: [origin], values: ["username": username, "password": password], backgroundAllowed: false)
    }
}
