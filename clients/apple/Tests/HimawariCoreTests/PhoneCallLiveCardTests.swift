import Foundation
import Testing
@testable import HimawariCore

struct PhoneCallLiveCardTests {
    @Test func theServersCardStateIsReadAsSent() throws {
        let talking = try JSONDecoder().decode(PhoneCallLiveState.self, from: Data(#"{"phase":"talking","talkingSince":1798081200}"#.utf8))
        #expect(talking.startedAt == Date(timeIntervalSince1970: 1_798_081_200))
        let dialing = try JSONDecoder().decode(PhoneCallLiveState.self, from: Data(#"{"phase":"dialing","talkingSince":null}"#.utf8))
        #expect(dialing.startedAt == nil)
        #expect(PhoneCallLiveState(phase: .over, talkingSince: 1_798_081_200).startedAt == nil)
    }

    @Test func tappingTheCardOpensThatCall() throws {
        let opening = PhoneCallOpening(callId: "phone-call-02", shop: "鮨 みなと & 森?")
        let url = try #require(PhoneCallLink.url(opening))
        #expect(PhoneCallLink.opening(in: url) == opening)
    }

    @Test(arguments: ["himawari://handover/export", "himawari://phone-call/", "himawari://phone-call/a/b?shop=x", "https://phone-call/a?shop=x", "himawari://phone-call/a"])
    func otherLinksOpenNoCall(_ text: String) throws {
        #expect(PhoneCallLink.opening(in: try #require(URL(string: text))) == nil)
    }
}
