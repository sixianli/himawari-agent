import Foundation
import HimawariCore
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
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, browser: .public, takeOver: false),
            connect: { _, _, _ in SentCommands() },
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
        #expect(!early.offersAnotherTry)
        let slow = try #require(live.words(at: start.addingTimeInterval(7)))
        #expect(slow.details == [L.format("browser.sight.noAnswerYet", "9")])
        await live.apply(.sight(opening(waited: 21, attempt: 2)), on: SentCommands())
        let again = try #require(live.words(at: start))
        #expect(again.details == [L.format("browser.sight.noAnswerYet", "21"), L.text("browser.sight.reopening")])
    }

    @Test func theChatDoesNotRepeatWhatItsOwnLineAlreadySaysNextToThePicture() throws {
        let slowOpening = try #require(BrowserSightWords(opening(waited: 21), waited: 21))
        #expect(slowOpening.besidePicture == nil)
        let nothingOpen = try #require(BrowserSightWords(BrowserSight(phase: .idle, site: ""), waited: 0))
        #expect(nothingOpen.besidePicture == nil)
        let refused = try #require(BrowserSightWords(BrowserSight(phase: .refused, site: "a.example"), waited: 0))
        #expect(refused.besidePicture == L.format("browser.sight.refusedShort", "a.example"))
        let unanswered = try #require(BrowserSightWords(BrowserSight(phase: .unanswered, site: "a.example"), waited: 30))
        #expect(unanswered.besidePicture == L.format("browser.sight.notOpened", "a.example"))
    }

    @Test func whileTheOwnerDrivesTheTopSaysSoInsteadOfStillWaitingForThem() throws {
        let words = try #require(BrowserSightWords(BrowserSight(phase: .needsYou, site: "a.example"), waited: 0))
        let driving = BrowserLiveStatus(sight: .needsYou, words: words, driving: true, standing: .waitingForOwner, host: "a.example")
        #expect(driving == BrowserLiveStatus(host: "a.example", state: L.text("browser.live.driving")))
        let watching = BrowserLiveStatus(sight: .needsYou, words: words, driving: false, standing: .waitingForOwner, host: "a.example")
        #expect(watching == BrowserLiveStatus(state: words.short))
        let gone = BrowserSight(phase: .unanswered, site: "a.example", waited: 30)
        let unanswered = BrowserLiveStatus(sight: .unanswered, words: BrowserSightWords(gone, waited: 30), driving: true, standing: .idle, host: "a.example")
        #expect(unanswered.whole == L.format("browser.sight.notOpened", "a.example"))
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
        await live.apply(.refused(reason: "BROWSER_BUSY"), on: SentCommands())
        #expect(live.notice == .busy)
        await live.apply(.sight(opening(waited: 0)), on: SentCommands())
        #expect(live.notice == nil)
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
