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

    private func wait(_ what: Comment, until done: () -> Bool) async {
        for _ in 0..<400 where !done() { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(done(), what)
    }

    private func isAlive(_ studio: LookStudio) -> Bool {
        if case .alive = studio.stage { true } else { false }
    }

    @Test func nothingIsSentBeforeTheFirstYesAndItIsAskedOnce() async {
        let studio = await studio()
        studio.shot(Data("photo".utf8))
        await wait("the first photo does not ask") { studio.asks }
        #expect(server.sent.isEmpty, "the photo left the phone before the yes")
        studio.decline()
        #expect(studio.stage == .aiming && !studio.asks && !looks.agreedToSend)
        studio.shot(Data("photo".utf8))
        await wait("the question does not come back after a no") { studio.asks }
        studio.agree()
        await wait("the thing did not come to life") { isAlive(studio) }
        #expect(server.sent == [Data("only 1".utf8)], "more than the thing in the middle was sent")
        studio.startOver()
        studio.shot(Data("photo".utf8))
        await wait("the second photo did not go straight on") { isAlive(studio) }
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
        await wait("the face was not reported") { if case .stopped(_, .face) = studio.stage { true } else { false } }
        #expect(server.sent.isEmpty)
        studio.tryAgain()
        #expect(server.sent.isEmpty, "trying again sends the photo with a face")
    }

    @Test func itComesAliveWhereItStoodAndOnlyKeepingChangesTheLook() async {
        let studio = await studio()
        looks.agreeToSend()
        studio.shot(Data("photo".utf8))
        await wait("the thing did not come to life") { isAlive(studio) }
        guard case let .alive(_, living, place) = studio.stage else { return }
        #expect(abs(place.left - 0.2) < 1e-9 && abs(place.top - 0.15) < 1e-9 && abs(place.side - 0.6) < 1e-9)
        #expect(looks.shown == .sunflower && server.chosen.isEmpty)
        await looks.refresh()
        #expect(living.shown.file(.idle).map { FileManager.default.fileExists(atPath: $0.path) } == true, "a refresh throws the picture away while it is looked at")
        studio.leave()
        await wait("the look nobody kept stays on the server") { server.deleted == ["mug"] }
        #expect(looks.shown == .sunflower && looks.current == "sunflower")
    }

    @Test func keepingItPutsItOnAndDeletesNothing() async {
        let studio = await studio()
        looks.agreeToSend()
        studio.shot(Data("photo".utf8))
        await wait("the thing did not come to life") { isAlive(studio) }
        server.refuses = true
        await studio.keep()
        #expect(!studio.kept && looks.couldNotChange && isAlive(studio))
        server.refuses = false
        await studio.keep()
        #expect(studio.kept && looks.shown.id == "mug" && looks.listed?.looks.last?.id == "mug")
        studio.leave()
        try? await Task.sleep(for: .milliseconds(30))
        #expect(server.deleted.isEmpty)
    }

    @Test func aPhotoFromTheAlbumWaitsForTheRightThing() async {
        let studio = await studio()
        looks.agreeToSend()
        studio.picked(Data("photo".utf8))
        await wait("the photo is not shown") { if case .picked = studio.stage { true } else { false } }
        #expect(server.sent.isEmpty)
        studio.aim(at: Finder.plant)
        studio.bringToLife()
        await wait("the plant did not come to life") { isAlive(studio) }
        #expect(server.sent == [Data("only 2".utf8)])
    }

    @Test func leavingWhileItIsDrawnLeavesNothingBehind() async {
        let studio = await studio()
        looks.agreeToSend()
        server.drawingTakes = .milliseconds(80)
        studio.shot(Data("photo".utf8))
        await wait("drawing did not start") { !server.sent.isEmpty }
        studio.leave()
        try? await Task.sleep(for: .milliseconds(150))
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
            await wait("\(problem) is not shown") { if case .stopped(_, problem) = studio.stage { true } else { false } }
            #expect(problem.maySucceedAgain == again)
        }
        server.drawingFails = nil
        studio.tryAgain()
        await wait("trying again did not use the photo that is still here") { isAlive(studio) }
    }

    @Test func theReasonOfARefusalIsReadFromTheAnswer() {
        let answer = HTTPExchangeResponse(status: 422, body: Data(#"{"code":"LOOK_NOT_ALLOWED","refusal":"gory"}"#.utf8))
        #expect(throws: DeviceAPIError.server(status: 422, code: "LOOK_NOT_ALLOWED", reason: "gory")) { try DeviceHTTPClient.check(answer) }
    }
}
