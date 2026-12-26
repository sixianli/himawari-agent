import Foundation
import Testing
@testable import HimawariCore

@Suite struct ProjectProgramTests {
    private func read(_ text: String) throws -> ProjectProgramView {
        try JSONDecoder().decode(ProjectProgramView.self, from: Data(text.utf8))
    }

    @Test func readsWhatIsRunningAndWhyItDidNotStart() throws {
        let url = try #require(URL(string: "http://localhost:3000"))
        #expect(try read(#"{"state":"known","programs":[{"name":"web","url":"http://localhost:3000","state":"ready"}]}"#)
            == ProjectProgramView(state: .known, programs: [ProjectProgram(name: "web", url: url, state: .ready)]))
        #expect(try read(#"{"state":"known","programs":[{"name":"web","url":"http://localhost:3000","state":"failed","log":"no config"}]}"#)
            .programs.first?.log == "no config")
        #expect(try read(#"{"state":"checking","programs":[]}"#).state == .checking)
    }

    @Test func refusesAStateItDoesNotKnowInsteadOfShowingItAsRunning() {
        #expect(throws: DecodingError.self) { try read(#"{"state":"known","programs":[{"name":"web","url":"http://localhost:3000","state":"maybe"}]}"#) }
    }
}
