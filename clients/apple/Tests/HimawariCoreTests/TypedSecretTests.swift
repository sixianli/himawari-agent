import Foundation
@testable import HimawariCore
import Testing

@Suite struct TypedSecretTests {
    struct Exam: Decodable {
        struct Case: Decodable, Sendable, CustomTestStringConvertible {
            let say: String
            let text: String
            let cardWaiting: Bool?
            let `where`: String?
            let value: String?

            var testDescription: String { say }
        }

        let stands: [String]
        let cases: [Case]
    }

    static let exam: Exam = {
        let url = Bundle.module.url(forResource: "typed-secrets", withExtension: "json", subdirectory: "Fixtures")!
        return try! JSONDecoder().decode(Exam.self, from: Data(contentsOf: url))
    }()

    @Test(arguments: exam.cases) func thePhoneAnswersTheSameExamAsTheServer(_ asked: Exam.Case) {
        let found = TypedSecret.find(in: asked.text, cardWaiting: asked.cardWaiting ?? false)
        #expect(found?.place.rawValue == asked.where)
        #expect(found?.value == asked.value)
    }

    @Test func thePasswordIsGoneFromWhatIsSentOnceItIsStored() {
        for asked in Self.exam.cases {
            guard let found = TypedSecret.find(in: asked.text) else { continue }
            for stand in Self.exam.stands {
                let rest = found.rest(of: asked.text, standing: stand)
                #expect(!rest.contains(found.value))
                #expect(rest.isEmpty == (found.place == .whole))
                #expect(TypedSecret.find(in: rest)?.value != found.value)
            }
        }
    }
}
