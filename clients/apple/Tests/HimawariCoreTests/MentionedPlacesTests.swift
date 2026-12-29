import Foundation
@testable import HimawariCore
import Testing

struct MentionedPlacesTests {
    private func place(_ words: String, _ thread: String) throws -> MentionedPlace {
        MentionedPlace(words: words, url: try #require(ProjectLinePlace(projectId: "project:1", threadId: thread).url))
    }

    @Test func theFirstMentionOfAJobLeadsToItAndTheRestStayPlain() throws {
        let dragging = try place("拖动卡片", "thread:drag")
        let linked = MentionedPlaces.linking("拖动卡片好了，拖动卡片时不再闪。", [dragging])
        #expect(linked == "[拖动卡片](\(dragging.url.absoluteString))好了，拖动卡片时不再闪。")
    }

    @Test func theLongerNameWinsWhereTwoOverlap() throws {
        let short = try place("登录", "thread:short")
        let long = try place("登录页面", "thread:long")
        let linked = MentionedPlaces.linking("登录页面好了，登录还在做", [short, long])
        #expect(linked == "[登录页面](\(long.url.absoluteString))好了，[登录](\(short.url.absoluteString))还在做")
    }

    @Test(arguments: ["看 `登录` 这个词", "[登录](https://example.com)", "https://example.com/登录", "```\n登录\n```", "没说到哪件", "登"])
    func codeLinksAndOtherWordsAreLeftAlone(text: String) throws {
        #expect(MentionedPlaces.linking(text, [try place("登录", "thread:1"), try place("登", "thread:2")]) == text)
    }

    @Test func aPlaceSurvivesItsLinkAndOtherLinksAreNotPlaces() throws {
        let place = ProjectLinePlace(projectId: "project:1", threadId: "thread:subthread:a&b")
        #expect(ProjectLinePlace(try #require(place.url)) == place)
        #expect(ProjectLinePlace(try #require(URL(string: "https://example.com/?project=1&thread=2"))) == nil)
    }
}
