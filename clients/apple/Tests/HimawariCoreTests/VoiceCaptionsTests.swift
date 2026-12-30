import Foundation
import Testing
@testable import HimawariCore

@Suite struct VoiceCaptionsTests {
    private func heard(_ from: Int, _ to: Int, _ text: String, final: Bool = true) -> VoiceHeard {
        VoiceHeard(fromMs: from, toMs: to, text: text, isFinal: final)
    }

    @Test func theOwnersWordsGrowInOneBubbleAndTheFinalOnesReplaceTheGuess() {
        var captions = VoiceCaptions()
        captions.heard(heard(200, 900, "周五去打半", final: false))
        #expect(captions.lines.map(\.text) == ["周五去打半"])
        captions.heard(heard(200, 1200, "周五去大阪"))
        captions.heard(heard(1200, 2000, "见田中", final: false))
        #expect(captions.lines.map(\.text) == ["周五去大阪见田中"])
        #expect(captions.lines.map(\.role) == [.owner])
    }

    @Test func eachSideGetsItsOwnBubbleInTheOrderTheySpoke() {
        var captions = VoiceCaptions()
        captions.heard(heard(0, 2000, "几点出门合适"))
        captions.speaking(reply: 1, atMs: 3000)
        captions.saying(reply: 1, text: "我查一下")
        captions.saying(reply: 1, text: "，稍等。")
        captions.heard(heard(4000, 5000, "对了，冷吗"))
        captions.speaking(reply: 2, atMs: 6000)
        captions.saying(reply: 2, text: "我一起查。")
        #expect(captions.lines.map(\.text) == ["几点出门合适", "我查一下，稍等。", "对了，冷吗", "我一起查。"])
        #expect(captions.lines.map(\.role) == [.owner, .agent, .owner, .agent])
    }

    @Test func aFinalThatArrivesAfterTheReplyBeganStaysAboveIt() {
        var captions = VoiceCaptions()
        captions.heard(heard(0, 1800, "几点出门", final: false))
        captions.speaking(reply: 1, atMs: 2600)
        captions.saying(reply: 1, text: "好。")
        captions.heard(heard(0, 2000, "几点出门合适"))
        #expect(captions.lines.map(\.text) == ["几点出门合适", "好。"])
    }

    @Test func aKeptLineLeavesOnlyWhenItsMessageIsInTheChat() {
        var captions = VoiceCaptions()
        captions.heard(heard(0, 2000, "先说这件"))
        captions.heard(heard(2600, 3400, "再说一件"))
        captions.speaking(reply: 1, atMs: 4000)
        captions.saying(reply: 1, text: "好。")
        captions.kept(VoiceKept(throughMs: 2300, ownerMessageId: "m1", reply: nil, replyMessageId: nil))
        #expect(captions.lines.map(\.becomes) == ["m1", nil, nil])
        captions.kept(VoiceKept(throughMs: 3900, ownerMessageId: "m2", reply: 1, replyMessageId: "r1"))
        #expect(captions.lines.map(\.becomes) == ["m1", "m2", "r1"])
        captions.drop { ["m1", "r1"].contains($0) }
        #expect(captions.lines.map(\.text) == ["再说一件"])
        captions.drop { $0 == "m2" }
        #expect(captions.isEmpty)
    }

    @Test func someoneElsesWordsStandAsOneLineUntilTheOwnerSpeaksAgain() {
        var captions = VoiceCaptions()
        captions.heard(heard(0, 2000, "几点出门合适"))
        captions.speaking(reply: 1, atMs: 3000)
        captions.saying(reply: 1, text: "八点五十。")
        captions.ignored(VoiceIgnored(fromMs: 4000, toMs: 6000, text: "明天降温"))
        captions.ignored(VoiceIgnored(fromMs: 9000, toMs: 11_000, text: "广告之后回来"))
        #expect(captions.lines.map(\.role) == [.owner, .agent, .system])
        captions.kept(VoiceKept(throughMs: 3900, ownerMessageId: "m1", reply: 1, replyMessageId: "r1"))
        #expect(captions.lines.last?.text == "广告之后回来")
        captions.kept(VoiceKept(throughMs: 15_000, ownerMessageId: "m2", reply: nil, replyMessageId: nil))
        #expect(captions.lines.map(\.role) == [.owner, .agent])
    }

    @Test func claimingTheIgnoredWordsTakesTheLineAway() {
        var captions = VoiceCaptions()
        captions.ignored(VoiceIgnored(fromMs: 4000, toMs: 6000, text: "改成下午的"))
        #expect(captions.claimIgnored() == "改成下午的")
        #expect(captions.claimIgnored() == nil)
        #expect(captions.isEmpty)
    }

    @Test func aReplyTheServerDidNotKeepGoesAway() {
        var captions = VoiceCaptions()
        captions.speaking(reply: 1, atMs: 100)
        captions.saying(reply: 1, text: "好，我记下了。")
        captions.kept(VoiceKept(throughMs: 0, ownerMessageId: nil, reply: 1, replyMessageId: nil))
        #expect(captions.isEmpty)
    }

    @Test func wordsMeantForSomeoneElseGoAwayAndLaterWordsStay() {
        var captions = VoiceCaptions()
        captions.heard(heard(0, 1900, "舅舅快看我搭的积木"))
        captions.heard(heard(3000, 4900, "在不在"))
        captions.kept(VoiceKept(throughMs: 2000, ownerMessageId: nil, reply: nil, replyMessageId: nil))
        #expect(captions.lines.map(\.text) == ["在不在"])
    }

    @Test func aReplyCutShortIsMarked() {
        var captions = VoiceCaptions()
        captions.speaking(reply: 1, atMs: 100)
        captions.saying(reply: 1, text: "11:57 到，中间可以")
        captions.stopped(reply: 1)
        #expect(captions.lines.map(\.cut) == [true])
    }
}
