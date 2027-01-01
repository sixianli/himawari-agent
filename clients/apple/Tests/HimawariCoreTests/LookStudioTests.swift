import Foundation
import Testing
@testable import HimawariCore

private final class Finder: LookFinding, @unchecked Sendable {
    static let mug = LookThing(id: 1, left: 0.3, top: 0.3, width: 0.4, height: 0.4)
    static let plant = LookThing(id: 2, left: 0.05, top: 0.05, width: 0.2, height: 0.2)

    var problem: LookProblem?
    var found = [Finder.plant, Finder.mug]

    func photo(_ data: Data, asSeen: Bool) async throws -> LookPhoto { LookPhoto(data: data, width: 100, height: 100) }

    func things(in photo: LookPhoto) async throws -> [LookThing] {
        if let problem { throw problem }
        return found
    }

    func cut(_ thing: LookThing, from photo: LookPhoto) async throws -> LookCutOut {
        LookCutOut(png: Data("only \(thing.id)".utf8), square: LookFrame(left: 0.25, top: 0.25, side: 0.5))
    }
}

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct LookStudioTests {
    private let server = LooksServer()
    private let finder = Finder()
    private let looks = Looks(shelf: LookShelf(directory: FileManager.default.temporaryDirectory.appendingPathComponent("studio-\(UUID().uuidString)")))

    private func studio() async -> LookStudio {
        server.making = LookMaking(company: "Meta")
        looks.connect(server)
        await looks.refresh()
        return LookStudio(looks: looks, finder: finder)
    }

    private func settle(_ studio: LookStudio) async {
        while let work = studio.work {
            await work.value
            if work == studio.work { return }
        }
    }

    private func isAlive(_ studio: LookStudio) -> Bool {
        if case .alive = studio.stage { true } else { false }
    }

    private func problem(_ studio: LookStudio) -> LookProblem? {
        if case let .stopped(_, problem) = studio.stage { problem } else { nil }
    }

    private func things(_ studio: LookStudio) -> [LookThing] {
        if case let .picked(_, things, _) = studio.stage { things } else { [] }
    }

    @Test func nothingIsSentBeforeTheFirstYesAndItIsAskedOnce() async {
        let studio = await studio()
        studio.shot(Data("photo".utf8))
        await settle(studio)
        #expect(studio.asks, "the first photo does not ask")
        #expect(server.sent.isEmpty, "the photo left the phone before the yes")
        studio.decline()
        #expect(studio.stage == .aiming && !studio.asks && !looks.agreedToSend)
        studio.shot(Data("photo".utf8))
        await settle(studio)
        #expect(studio.asks, "the question does not come back after a no")
        studio.agree()
        await settle(studio)
        #expect(isAlive(studio), "the thing did not come to life")
        #expect(server.sent == [Data("only 1".utf8)], "more than the thing in the middle was sent")
        studio.startOver()
        studio.shot(Data("photo".utf8))
        await settle(studio)
        #expect(isAlive(studio), "the second photo did not go straight on")
        #expect(!studio.asks)
    }

    @Test func anotherCompanyIsAskedAboutAgain() async {
        _ = await studio()
        looks.agreeToSend()
        #expect(looks.agreedToSend)
        server.making = LookMaking(company: "Another")
        await looks.refresh()
        #expect(!looks.agreedToSend)
        looks.forget()
        server.making = LookMaking(company: "Meta")
        looks.connect(server)
        await looks.refresh()
        #expect(!looks.agreedToSend, "the yes of the account before is used for the next one")
    }

    @Test func aFaceNeverStartsDrawing() async {
        let studio = await studio()
        looks.agreeToSend()
        finder.problem = .face
        studio.shot(Data("photo".utf8))
        await settle(studio)
        #expect(problem(studio) == .face)
        #expect(server.sent.isEmpty)
        studio.tryAgain()
        #expect(server.sent.isEmpty, "trying again sends the photo with a face")
    }

    @Test func itComesAliveWhereItStoodAndOnlyKeepingChangesTheLook() async {
        let studio = await studio()
        looks.agreeToSend()
        studio.shot(Data("photo".utf8))
        await settle(studio)
        #expect(isAlive(studio), "the thing did not come to life")
        guard case let .alive(_, living, place) = studio.stage else { return }
        #expect(abs(place.left - 0.2) < 1e-9 && abs(place.top - 0.15) < 1e-9 && abs(place.side - 0.6) < 1e-9)
        #expect(looks.shown == .sunflower && server.chosen.isEmpty)
        await looks.refresh()
        #expect(living.shown.file(.idle).map { FileManager.default.fileExists(atPath: $0.path) } == true, "a refresh throws the picture away while it is looked at")
        studio.leave()
        await looks.leaving?.value
        #expect(server.deleted == ["mug"], "the look nobody kept stays on the server")
        #expect(looks.shown == .sunflower && looks.current == "sunflower")
    }

    @Test func keepingItPutsItOnAndDeletesNothing() async {
        let studio = await studio()
        looks.agreeToSend()
        studio.shot(Data("photo".utf8))
        await settle(studio)
        #expect(isAlive(studio), "the thing did not come to life")
        server.refuses = true
        await studio.keep()
        #expect(!studio.kept && looks.couldNotChange && isAlive(studio))
        server.refuses = false
        await studio.keep()
        #expect(studio.kept && looks.shown.id == "mug" && looks.listed?.looks.last?.id == "mug")
        studio.leave()
        #expect(looks.leaving == nil && server.deleted.isEmpty)
    }

    @Test func aPhotoFromTheAlbumWaitsForTheRightThing() async {
        let studio = await studio()
        looks.agreeToSend()
        studio.picked(Data("photo".utf8))
        await settle(studio)
        #expect(things(studio) == [Finder.plant, Finder.mug])
        #expect(server.sent.isEmpty)
        studio.aim(at: Finder.plant)
        studio.bringToLife()
        await settle(studio)
        #expect(isAlive(studio), "the plant did not come to life")
        #expect(server.sent == [Data("only 2".utf8)])
    }

    @Test func leavingWhileItIsDrawnLeavesNothingBehind() async {
        let studio = await studio()
        looks.agreeToSend()
        server.drawingTakes = .seconds(3600)
        studio.shot(Data("photo".utf8))
        for await _ in server.drawing.stream { break }
        let drawing = studio.work
        studio.leave()
        await drawing?.value
        #expect(!isAlive(studio) && looks.shown == .sunflower && server.chosen.isEmpty)
    }

    @Test func everyReasonIsToldApartAndOnlyPassingOnesOfferAnotherTry() async {
        let studio = await studio()
        looks.agreeToSend()
        let reasons: [(DeviceAPIError, LookProblem, Bool)] = [
            (.server(status: 422, code: "LOOK_NOT_ALLOWED", reason: "someone_elses_character"), .notAllowed(.someoneElses), false),
            (.server(status: 422, code: "LOOK_NOT_ALLOWED", reason: "something new"), .notAllowed(nil), false),
            (.server(status: 409, code: "LOOK_MONTH_USED_UP"), .monthUsedUp, false),
            (.server(status: 503, code: "LOOK_MAKER_UNAVAILABLE"), .unavailable, false),
            (.server(status: 409, code: "LOOK_BEING_DRAWN"), .busy, true),
            (.server(status: 503, code: "LOOK_NOT_DRAWN"), .notDrawn, true),
        ]
        for (error, problem, again) in reasons {
            server.drawingFails = error
            studio.shot(Data("photo".utf8))
            await settle(studio)
            #expect(self.problem(studio) == problem)
            #expect(problem.maySucceedAgain == again)
        }
        server.drawingFails = nil
        studio.tryAgain()
        await settle(studio)
        #expect(isAlive(studio), "trying again did not use the photo that is still here")
    }

    @Test func theReasonOfARefusalIsReadFromTheAnswer() {
        let answer = HTTPExchangeResponse(status: 422, body: Data(#"{"code":"LOOK_NOT_ALLOWED","refusal":"gory"}"#.utf8))
        #expect(throws: DeviceAPIError.server(status: 422, code: "LOOK_NOT_ALLOWED", reason: "gory")) { try DeviceHTTPClient.check(answer) }
    }
}
