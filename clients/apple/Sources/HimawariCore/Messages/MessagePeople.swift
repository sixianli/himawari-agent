import Foundation

public struct MessagePeople: Sendable, Equatable {
    public struct Person: Sendable, Equatable {
        public let names: [String]
        public let addresses: [String]

        public init(names: [String], addresses: [String]) {
            self.names = names.filter { !$0.isEmpty }
            self.addresses = addresses
        }
    }

    static let comparedDigits = 9

    public let areKnown: Bool
    private let people: [Person]
    private let nameOfKey: [String: String]

    public init(_ people: [Person]) {
        self.people = people
        areKnown = true
        nameOfKey = Dictionary(
            people.flatMap { person in person.names.first.map { name in person.addresses.map { (Self.key($0), name) } } ?? [] },
            uniquingKeysWith: { first, _ in first }
        )
    }

    private init() {
        people = []
        areKnown = false
        nameOfKey = [:]
    }

    public static let unknown = MessagePeople()

    static func key(_ address: String) -> String {
        let plain = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !plain.contains("@"), !plain.contains(where: \.isLetter) else { return plain }
        let digits = plain.unicodeScalars.filter { ("0" ... "9").contains($0) }
        return String(String.UnicodeScalarView(digits.suffix(comparedDigits)))
    }

    func name(of address: String) -> String? {
        nameOfKey[Self.key(address)]
    }

    func keys(for wish: String) -> Set<String> {
        let sought = PhotoSearch.folded(wish)
        guard !sought.isEmpty else { return [] }
        let named = people.filter { person in person.names.contains { PhotoSearch.folded($0).contains(sought) } }
        return Set(named.flatMap { $0.addresses.map(Self.key) } + [Self.key(wish)]).subtracting([""])
    }
}
