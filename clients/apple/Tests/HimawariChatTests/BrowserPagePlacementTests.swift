import CoreGraphics
import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

private final class SilentChannel: BrowserLiveChannel {
    func send(_ command: BrowserLiveCommand) async throws {}
    func receive() async throws -> BrowserLiveEvent? { nil }
    func close() {}
}

@MainActor
struct BrowserPagePlacementTests {
    private func model(takeOver: Bool = false) -> BrowserLiveModel {
        BrowserLiveModel(opening: BrowserLiveOpening(threadId: "thread", runId: nil, browser: .public, takeOver: takeOver), connect: { _, _, _ in SilentChannel() }, handBack: nil)
    }

    @Test func theLineUnderThePageSaysOnlyWhatMattersNow() async throws {
        let watched = model()
        #expect(BrowserLiveView.footer(watched, standing: .working, saying: "正在查车次", hasCard: false, resumes: true) == .saying("正在查车次"))
        #expect(BrowserLiveView.footer(watched, standing: .waitingForOwner, saying: nil, hasCard: true, resumes: true) == .card)
        #expect(BrowserLiveView.footer(watched, standing: .stopped, saying: nil, hasCard: false, resumes: true) == .stopped)
        #expect(BrowserLiveView.footer(watched, standing: .idle, saying: nil, hasCard: false, resumes: true) == nil)

        let driven = model()
        await driven.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: SilentChannel())
        #expect(BrowserLiveView.footer(driven, standing: .working, saying: "正在查车次", hasCard: true, resumes: true) == .stoodAside)
        #expect(BrowserLiveView.footer(driven, standing: .idle, saying: "说完了", hasCard: false, resumes: true) == nil)
    }

    @Test func aPageTallerThanItsRoomKeepsItsSizeAndStartsAtTheTop() {
        let page = CGSize(width: 402, height: 700)
        let roomAboveTheCard = CGSize(width: 402, height: 552)
        #expect(BrowserLiveCanvas.scale(of: page, in: roomAboveTheCard) == 1)
        #expect(BrowserLiveCanvas.margins(around: page, in: roomAboveTheCard, fromTheTop: true) == .init(side: 0, top: 0))
    }

    @Test func aPageShorterThanItsRoomStillStartsAtTheTop() {
        let page = CGSize(width: 402, height: 552)
        let room = CGSize(width: 402, height: 700)
        #expect(BrowserLiveCanvas.scale(of: page, in: room) == 1)
        #expect(BrowserLiveCanvas.margins(around: page, in: room, fromTheTop: true) == .init(side: 0, top: 0))
    }

    @Test func aWidePageFillsTheWidthAndAPhonePageOnATabletIsShownWhole() {
        let phone = CGSize(width: 402, height: 552)
        #expect(BrowserLiveCanvas.scale(of: CGSize(width: 1280, height: 2229), in: phone) == 402.0 / 1280)
        #expect(BrowserLiveCanvas.margins(around: CGSize(width: 402, height: 226), in: phone, fromTheTop: false) == .init(side: 0, top: 163))
        #expect(BrowserLiveCanvas.scale(of: CGSize(width: 400, height: 800), in: CGSize(width: 1000, height: 1200)) == 1.5)
    }

    @Test func theScreenIsRememberedForTheNextPage() throws {
        let defaults = try #require(UserDefaults(suiteName: "browser-live-place-\(UUID().uuidString)"))
        #expect(BrowserLivePlace.place(in: defaults) == nil)
        BrowserLivePlace.remember(CGSize(width: 402, height: 688.3), scale: 3, in: defaults)
        #expect(BrowserLivePlace.place(in: defaults) == OwnerScreen(width: 402, height: 688, scale: 3, mobile: BrowserLivePlace.mobile))
    }
}
