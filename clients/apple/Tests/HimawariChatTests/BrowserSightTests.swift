import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI
import Testing
@testable import HimawariChat

private final class SentCommands: BrowserLiveChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var commands: [BrowserLiveCommand] = []

    var sent: [BrowserLiveCommand] { lock.withLock { commands } }

    func send(_ command: BrowserLiveCommand) async throws { lock.withLock { commands.append(command) } }
    func receive() async throws -> BrowserLiveEvent? { nil }
    func close() {}
}

@MainActor
struct BrowserSightTests {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private let frame = BrowserLiveEvent.decode(Data(#"{"type":"frame","data":"AA==","width":402,"height":720,"url":"https://a.example/"}"#.utf8))

    private func model() -> BrowserLiveModel {
        let start = start
        return BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, takeOver: false),
            connect: { _, _ in SentCommands() },
            handBack: nil,
            now: { start }
        )
    }

    private func opening(waited: TimeInterval, attempt: Int = 1) -> BrowserSight {
        BrowserSight(phase: .opening, site: "google.com", waited: waited, attempt: attempt, slowAfter: 8)
    }

    @Test func aPageThatIsOpeningNamesItsSiteAndCountsTheWaitOnceItIsSlow() async throws {
        let live = model()
        await live.apply(.sight(opening(waited: 2)), on: SentCommands())
        #expect(live.phase == .live)
        let early = try #require(live.words(at: start.addingTimeInterval(5)))
        #expect(early.title == L.format("browser.sight.opening", "google.com"))
        #expect(early.details.isEmpty)
        #expect(early.isOpening)
        #expect(!early.offersAnotherTry)
        let slow = try #require(live.words(at: start.addingTimeInterval(7)))
        #expect(slow.details == [L.format("browser.sight.noAnswerYet", "9")])
        await live.apply(.sight(opening(waited: 21, attempt: 2)), on: SentCommands())
        let again = try #require(live.words(at: start))
        #expect(again.details == [L.format("browser.sight.noAnswerYet", "21"), L.text("browser.sight.reopening")])
    }

    @Test func whileTheOwnerDrivesTheTopSaysSoInsteadOfStillWaitingForThem() throws {
        let words = try #require(BrowserSightWords(BrowserSight(phase: .needsYou, site: "a.example"), waited: 0))
        let driving = BrowserLiveStatus(sight: .needsYou, words: words, driving: true, standing: .waitingForOwner, host: "a.example")
        #expect(driving == BrowserLiveStatus(host: "a.example", state: L.text("browser.live.driving")))
        let watching = BrowserLiveStatus(sight: .needsYou, words: words, driving: false, standing: .waitingForOwner, host: "a.example")
        #expect(watching.whole == words.short)
        let gone = BrowserSight(phase: .unanswered, site: "a.example", waited: 30)
        let unanswered = BrowserLiveStatus(sight: .unanswered, words: BrowserSightWords(gone, waited: 30), driving: true, standing: .idle, host: "a.example")
        #expect(unanswered.whole == L.format("browser.sight.notOpened", "a.example"))
    }

    private func drawn(_ view: some View, width: CGFloat? = nil, size: DynamicTypeSize) -> CGImage? {
        ImageRenderer(content: view
            .hmType(DesignTokens.TypeScale.secondary)
            .environment(\.dynamicTypeSize, size)
            .frame(width: width, alignment: .leading)).cgImage
    }

    private func pixels(_ image: CGImage?) -> Data? {
        image?.dataProvider?.data as Data?
    }

    @Test(arguments: [BrowserSight.Phase.unanswered, .failed, .refused, .needsYou], [DynamicTypeSize.large, .accessibility5])
    func whenThereIsNoRoomTheAddressGoesFirstAndWhatHappenedStaysWhole(_ phase: BrowserSight.Phase, _ size: DynamicTypeSize) throws {
        let words = try #require(BrowserSightWords(BrowserSight(phase: phase, site: "fruit.example", waited: 30), waited: 30))
        let status = BrowserLiveStatus(sight: phase, words: words, driving: false, standing: .working, host: "fruit.example")
        let line = BrowserLiveStatusLine(status: status)
        for (text, isWhole) in [(words.outcome, false), (words.short, true)] {
            let alone = Text(text).lineLimit(1)
            let tight = CGFloat(try #require(drawn(alone, size: size)).width) + 1
            for width in [tight, tight + DesignTokens.Chat.liveHostRoom / 2] {
                #expect(pixels(drawn(line, width: width, size: size)) == pixels(drawn(alone, width: width, size: size)), "with room for “\(text)” the top line shows something else, whole \(isWhole)")
            }
        }
    }

    @Test func aBareSiteIsReadOutAsHimawarisBrowserShowingThatSite() {
        let idle = BrowserLiveStatus(sight: .shown, words: nil, driving: false, standing: .idle, host: "a.example")
        #expect(idle.whole == "a.example")
        #expect(idle.spokenName == L.text("browser.live.title"))
        #expect(idle.spokenValue == "a.example")
        let working = BrowserLiveStatus(sight: .shown, words: nil, driving: false, standing: .working, host: "a.example")
        #expect(working.spokenName == working.whole)
        #expect(working.spokenValue.isEmpty)
    }

    @Test func theOldPictureGoesAwayWhileAnotherPageOpensAndStaysWhenTheSiteRefusesOrNeedsTheOwner() async throws {
        let live = model()
        let channel = SentCommands()
        await live.apply(try #require(frame), on: channel)
        #expect(live.frame != nil)
        await live.apply(.sight(opening(waited: 0)), on: channel)
        #expect(live.frame == nil)
        await live.apply(try #require(frame), on: channel)
        for phase in [BrowserSight.Phase.refused, .needsYou, .shown] {
            await live.apply(.sight(BrowserSight(phase: phase, site: "a.example")), on: channel)
            #expect(live.frame != nil)
        }
    }

    @Test func aSiteThatNeverAnsweredSaysHowLongAndOffersAnotherTryThatAsksTheBrowser() async throws {
        let live = model()
        let gone = try #require(BrowserSightWords(BrowserSight(phase: .unanswered, site: "google.com", waited: 30, attempt: 2), waited: 30))
        #expect(gone.title == L.format("browser.sight.notOpened", "google.com"))
        #expect(gone.details == [L.format("browser.sight.unansweredAfterReopening", "30")])
        #expect(gone.offersAnotherTry)
        #expect(!gone.isOpening)
        await live.apply(.refused(reason: "BROWSER_BUSY"), on: SentCommands())
        #expect(live.notice == .busy)
        await live.apply(.sight(opening(waited: 0)), on: SentCommands())
        #expect(live.notice == nil)
    }

    @Test func aSiteThatRefusedLatelyOffersAnotherTryAndTheOwnersNetworkInsteadOfAPicture() async throws {
        let live = model()
        await live.apply(try #require(frame), on: SentCommands())
        let lately = BrowserSight(phase: .refused, site: "jal.co.jp", why: "lately", url: "https://www.jal.co.jp/seats")
        await live.apply(.sight(lately), on: SentCommands())
        #expect(live.frame == nil)
        #expect(live.ownAddress == URL(string: "https://www.jal.co.jp/seats"))
        let words = try #require(BrowserSightWords(lately, waited: 0))
        #expect(words.title == L.format("browser.sight.refused", "jal.co.jp"))
        #expect(words.details == [OwnDevice.text("browser.phone.tryOwnNetwork")])
        #expect(words.offersAnotherTry)
        let seen = try #require(BrowserSightWords(BrowserSight(phase: .refused, site: "jal.co.jp"), waited: 0))
        #expect(seen.details.isEmpty)
        #expect(!seen.offersAnotherTry)
    }

    @Test func theOwnersNetworkOpensTheRefusedAddressAndOtherwiseThePageInFront() async throws {
        let live = model()
        #expect(live.ownAddress == nil)
        await live.apply(.sight(BrowserSight(phase: .refused, site: "a.example", url: "https://a.example/wanted?q=1")), on: SentCommands())
        await live.apply(try #require(frame), on: SentCommands())
        #expect(live.ownAddress == URL(string: "https://a.example/wanted?q=1"))
        await live.apply(.sight(BrowserSight(phase: .shown, site: "a.example", url: "https://a.example/older")), on: SentCommands())
        #expect(live.ownAddress == URL(string: "https://a.example/"))
        await live.apply(.sight(BrowserSight(phase: .opening, site: "b.example", url: "https://b.example/next")), on: SentCommands())
        #expect(live.ownAddress == URL(string: "https://b.example/next"))
        await live.apply(.sight(BrowserSight(phase: .failed, url: "chrome-error://dino")), on: SentCommands())
        #expect(live.ownAddress == nil)
    }

    @Test func everyReasonHasItsOwnWordsAndAnUnknownOneSaysOnlyThatItDidNotConnect() {
        func detail(_ why: String?) -> String? {
            BrowserSightWords(BrowserSight(phase: .failed, site: "a.example", why: why), waited: 0)?.details.first
        }
        let known = ["not_allowed", "no_such_site", "certificate", "hung_up"].map(detail)
        #expect(Set(known).count == 4)
        #expect(!known.contains(L.text("browser.sight.why.other")))
        #expect(detail("other") == L.text("browser.sight.why.other"))
        #expect(detail(nil) == L.text("browser.sight.why.other"))
    }

    @Test func aPageInViewSaysNothingUntilTheNextOneIsSlow() async {
        let live = model()
        await live.apply(.sight(BrowserSight(phase: .shown, site: "a.example", slowAfter: 8)), on: SentCommands())
        #expect(live.words(at: start.addingTimeInterval(60)) == nil)
        await live.apply(.sight(BrowserSight(phase: .shown, site: "a.example", slowAfter: 8, loading: .init(site: "b.example", waited: 1))), on: SentCommands())
        #expect(live.words(at: start.addingTimeInterval(6)) == nil)
        #expect(live.words(at: start.addingTimeInterval(7))?.short == L.format("browser.sight.opening", "b.example"))
    }

    @Test func aServerThatSaysNothingAboutItsStateKeepsTheOldBehaviour() async throws {
        let live = model()
        await live.apply(try #require(frame), on: SentCommands())
        #expect(live.sight == nil)
        #expect(live.words(at: start) == nil)
        #expect(live.frame != nil)
    }
}
