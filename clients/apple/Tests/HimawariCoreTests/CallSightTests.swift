import Foundation
@testable import HimawariCore
import XCTest

private struct Frame: LivePicture {
    let takenAt = Date()
    let width = 600
    let height = 800
    let scale = 0.5
    let up = PictureSide.up
    let glimpse = PictureGlimpse(shades: [UInt8](repeating: 90, count: PictureGlimpse.side * PictureGlimpse.side))!
    func readWords() async throws -> [PictureLine] { [] }
    func jpeg(covering areas: [PictureArea]) throws -> Data { Data([1]) }
}

private final class StagedCamera: CallCamera, @unchecked Sendable {
    let pictures: AsyncStream<LivePicture>
    let lens: AsyncStream<LivePicture>.Continuation
    let hasLight = true
    let source: SightSource
    private let allowed: Bool
    private let works: Bool
    private let lock = NSLock()
    private var happened: [String] = []

    init(_ source: SightSource = .camera, allowed: Bool = true, works: Bool = true) {
        self.source = source
        self.allowed = allowed
        self.works = works
        (pictures, lens) = AsyncStream.makeStream(of: LivePicture.self)
    }

    func mayLook() async -> Bool { allowed }
    func open() async throws {
        guard works else { throw URLError(.cannotOpenFile) }
        note("opened")
    }
    func light(_ on: Bool) { note(on ? "lit" : "dark") }
    func close() { note("closed") }
    var story: [String] { lock.withLock { happened } }
    private func note(_ what: String) { lock.withLock { happened.append(what) } }
}

private actor Eyes: LivePictureServer {
    private(set) var calls: [String] = []
    private var refusing: Int?

    func secrets(in lines: [PictureLine], of picture: LivePicture, callId: String) async throws -> [PictureArea] { [] }
    func show(_ jpeg: Data, label: LivePictureLabel) async throws {
        if let refusing { throw DeviceAPIError.server(status: refusing, code: nil) }
        calls.append(label.callId)
    }
    func refuse(with status: Int?) { refusing = status }
}

private final class QuietGear: VoiceCallGear, VoiceCallSpeaker, VoiceSpeech, @unchecked Sendable {
    let captured = AsyncStream<VoiceCaptured> { _ in }
    let news = AsyncStream<VoiceGearNews> { _ in }
    var speaker: VoiceCallSpeaker { self }
    var speech: VoiceSpeech { self }
    func mayListen() async -> Bool { true }
    func open() async throws {}
    func settle(throughMs: Int) {}
    func mute(_ muted: Bool) {}
    func levels() -> [Double] { [] }
    func ring(_ sound: Data) async {}
    func close() async {}
    func finishWords() async {}
    func sound(saying sentence: String) -> AsyncStream<Data> { AsyncStream { $0.finish() } }
    func begin(reply: Int) {}
    func play(_ sound: Data) {}
    func pause() {}
    func resume() {}
    func stop() -> Int { 0 }
    func finishPlaying(reply: Int) async {}
}

private final class StagedLine: VoiceCallChannel, @unchecked Sendable {
    private let arrivals: AsyncStream<VoiceCallNews>
    let server: AsyncStream<VoiceCallNews>.Continuation
    private let lock = NSLock()
    private var sent: [PictureViewState] = []

    init() { (arrivals, server) = AsyncStream.makeStream(of: VoiceCallNews.self) }

    func send(_ frame: VoiceCallFrame) async throws {
        if case let .view(state) = frame { lock.withLock { sent.append(state) } }
    }
    func send(sound: Data) async throws {}
    func receive() async throws -> VoiceCallNews? {
        for await arrival in arrivals { return arrival }
        return nil
    }
    func close() { server.finish() }
    var told: [PictureViewState] { lock.withLock { sent } }
}

@MainActor
private final class Surface: VoiceCallLiveSurface {
    var states: [VoiceCallLiveState] = []
    func show(_ state: VoiceCallLiveState, staleAt: Date) async { states.append(state) }
    func end() async {}
}

@MainActor
private final class Exchange {
    var line = StagedLine()
    var dialled: [String] = []

    func dial(_ callId: String) -> StagedLine {
        dialled.append(callId)
        return line
    }
}

@MainActor
final class CallSightTests: XCTestCase {
    private let eyes = Eyes()
    private let exchange = Exchange()
    private var line: StagedLine {
        get { exchange.line }
        set { exchange.line = newValue }
    }
    private var dialled: [String] {
        get { exchange.dialled }
        set { exchange.dialled = newValue }
    }

    private func call(_ camera: StagedCamera, screen: StagedCamera? = nil, sees: Bool = true, firstTime: Bool = false, reminderSeconds: TimeInterval = 6, giveUpSeconds: TimeInterval = 15) async -> (VoiceConversation, CallSight) {
        var makeScreen: (@MainActor () -> CallCamera)?
        if let screen { makeScreen = { screen } }
        let sight = CallSight(server: eyes, camera: { camera }, screen: makeScreen, takeFirstTime: { firstTime }, giveUpSeconds: giveUpSeconds, reminderSeconds: reminderSeconds)
        let conversation = VoiceConversation(
            connect: { [exchange] _, callId in await exchange.dial(callId) },
            gear: { QuietGear() },
            sight: sight
        )
        conversation.start(in: "main")
        await until { !self.dialled.isEmpty }
        line.server.yield(.state(live: true, now: .thinking, sees: sees))
        await until { conversation.status == .thinking }
        return (conversation, sight)
    }

    private func until(line number: UInt = #line, _ met: () async -> Bool) async {
        for _ in 0 ..< 600 {
            if await met() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("never happened", line: number)
    }

    func testWhatTheCameraSeesGoesToTheServerUnderThisCallAndOneTapStopsIt() async {
        let camera = StagedCamera()
        let (conversation, sight) = await call(camera)
        XCTAssertTrue(conversation.canShow)
        XCTAssertFalse(sight.isOpen, "the camera opened by itself")
        sight.toggle()
        XCTAssertFalse(sight.seeing, "it says it sees before anything was sent")
        camera.lens.yield(Frame())
        await until { sight.seeing }
        let calls = await eyes.calls
        XCTAssertEqual(calls, dialled)

        sight.toggle()
        XCTAssertFalse(sight.isOpen)
        XCTAssertEqual(camera.story, ["opened", "closed"])
        await until { self.line.told == [.opened, .closed] }
        XCTAssertTrue(conversation.active, "closing the camera ended the call")
    }

    func testTheServerHearsAtOnceThatTheCameraIsOpenAndAgainThatItClosedBeforeAnyPicture() async {
        let (_, sight) = await call(StagedCamera())
        sight.toggle()
        await until { self.line.told == [.opened] }
        sight.toggle()
        await until { self.line.told == [.opened, .closed] }
        sight.toggle()
        await until { self.line.told.prefix(3) == [.opened, .closed, .opened] }
    }

    func testAServerWithoutEyesOffersNoCamera() async {
        let camera = StagedCamera()
        let (conversation, sight) = await call(camera, sees: false)
        XCTAssertFalse(conversation.canShow)
        sight.toggle()
        XCTAssertFalse(sight.isOpen)
        XCTAssertEqual(camera.story, [])
    }

    func testBeingToldToStopLookingOrHangingUpClosesTheCameraAndItStaysClosed() async {
        let camera = StagedCamera()
        let (conversation, sight) = await call(camera)
        sight.toggle()
        await until { camera.story == ["opened"] }
        line.server.yield(.stopShowing)
        await until { !sight.isOpen }
        line.server.yield(.state(live: true, now: .speaking, sees: true))
        await until { conversation.status == .speaking }
        XCTAssertFalse(sight.isOpen, "the camera opened again by itself")
        sight.toggle()
        conversation.hangUp()
        XCTAssertFalse(sight.isOpen)
        XCTAssertFalse(conversation.canShow)
        sight.toggle()
        XCTAssertFalse(sight.isOpen, "the camera opens without a call")
    }

    func testThePasswordReminderShowsForAWhileTheFirstTimeAndTheServerHearsNothingOfIt() async {
        let (_, sight) = await call(StagedCamera(), firstTime: true, reminderSeconds: 0.2)
        sight.toggle()
        await until { sight.remindsPasswords }
        await until { !sight.remindsPasswords }
        XCTAssertTrue(sight.isOpen)
        XCTAssertEqual(line.told, [.opened])
    }

    func testThePasswordReminderGoesWithTheCamera() async {
        let (_, sight) = await call(StagedCamera(), firstTime: true)
        sight.toggle()
        await until { sight.remindsPasswords }
        sight.toggle()
        XCTAssertFalse(sight.remindsPasswords)
    }

    func testThePasswordReminderNeverComesAgain() async {
        let camera = StagedCamera()
        let (_, sight) = await call(camera)
        sight.toggle()
        await until { camera.story == ["opened"] }
        XCTAssertFalse(sight.remindsPasswords)
    }

    func testChoosingTheScreenSharesItWithoutOpeningTheCameraAndOneTapStopsIt() async {
        let camera = StagedCamera()
        let screen = StagedCamera(.screen)
        let (conversation, sight) = await call(camera, screen: screen, firstTime: true)
        XCTAssertTrue(sight.offersScreen)
        XCTAssertFalse(sight.sharesScreen, "the screen was shared by itself")
        sight.open(.screen)
        await until { sight.sharesScreen }
        screen.lens.yield(ScreenPicture(Frame(), seenAt: Date()))
        await until { sight.seeing }
        XCTAssertEqual(camera.story, [])
        XCTAssertEqual(line.told, [.opened])
        XCTAssertFalse(sight.remindsPasswords, "paper lying around was mentioned while the screen is shown")

        sight.toggle()
        XCTAssertFalse(sight.sharesScreen)
        XCTAssertEqual(screen.story, ["opened", "closed"])
        await until { self.line.told == [.opened, .closed] }
        XCTAssertTrue(conversation.active)
    }

    func testAPhoneThatCannotShareItsScreenOffersOnlyTheCamera() async {
        let camera = StagedCamera()
        let (_, sight) = await call(camera)
        XCTAssertFalse(sight.offersScreen)
        sight.open(.screen)
        XCTAssertFalse(sight.isOpen)
        sight.open(.camera)
        await until { sight.hasLight }
        XCTAssertFalse(sight.sharesScreen, "the camera is called the screen")
    }

    func testChangingYourMindAboutTheScreenSaysNothingAndAScreenThatDoesNotStartSaysSo() async {
        let (_, changed) = await call(StagedCamera(), screen: StagedCamera(.screen, allowed: false))
        changed.open(.screen)
        await until { !changed.isOpen }
        XCTAssertNil(changed.notice)

        dialled = []
        line = StagedLine()
        let (_, broken) = await call(StagedCamera(), screen: StagedCamera(.screen, works: false))
        broken.open(.screen)
        await until { broken.notice == .screenFailed }
        XCTAssertFalse(broken.sharesScreen)
    }

    func testTheCallCardSaysTheScreenIsSeenOnlyWhileItIsShared() async throws {
        let screen = StagedCamera(.screen)
        let (conversation, sight) = await call(StagedCamera(), screen: screen)
        let surface = Surface()
        let card = VoiceCallLiveCard(call: conversation, status: { conversation.status }, surface: surface)
        await until { surface.states.last?.seesScreen == false }
        sight.open(.screen)
        await until { surface.states.last?.seesScreen == true }
        screen.lens.finish()
        await until { surface.states.last?.seesScreen == false }
        withExtendedLifetime(card) {}

        let older = Data(#"{"status":"listening","startedAt":0}"#.utf8)
        XCTAssertFalse(try JSONDecoder().decode(VoiceCallLiveState.self, from: older).seesScreen)
    }

    func testARefusedCameraSaysWhy() async {
        let (_, sight) = await call(StagedCamera(allowed: false))
        sight.toggle()
        await until { sight.notice == .cameraDenied }
        XCTAssertFalse(sight.isOpen)
    }

    func testACameraThatDoesNotOpenOrIsTakenAwaySaysSoOrStops() async {
        let (_, broken) = await call(StagedCamera(works: false))
        broken.toggle()
        await until { broken.notice == .cameraFailed }
        XCTAssertFalse(broken.isOpen)

        let taken = StagedCamera()
        dialled = []
        line = StagedLine()
        let (_, sight) = await call(taken)
        sight.toggle()
        await until { taken.story == ["opened"] }
        taken.lens.finish()
        await until { !sight.isOpen }
        XCTAssertNil(sight.notice)
    }

    func testPicturesThatNeverArriveCloseTheCameraInsteadOfPretending() async {
        await eyes.refuse(with: 409)
        let camera = StagedCamera()
        let (_, sight) = await call(camera, giveUpSeconds: 0.05)
        sight.toggle()
        camera.lens.yield(Frame())
        await until { sight.notice == .notSeen }
        XCTAssertFalse(sight.isOpen)
        XCTAssertFalse(sight.seeing)
    }

    func testAfterTheCallIsDialledAgainThePicturesGoToTheNewCall() async {
        let camera = StagedCamera()
        let (_, sight) = await call(camera)
        sight.toggle()
        camera.lens.yield(Frame())
        await until { sight.seeing }
        let first = line
        line = StagedLine()
        first.server.yield(.ended(.closing))
        await until { self.dialled.count == 2 }
        line.server.yield(.state(live: true, sees: true))
        await until {
            camera.lens.yield(Frame())
            return await self.eyes.calls.last == self.dialled.last
        }
        XCTAssertNotEqual(dialled.first, dialled.last)
        XCTAssertEqual(camera.story, ["opened"], "the camera was closed or opened again")
    }

    func testTheLightIsOnlyOnWhileLooking() async {
        let camera = StagedCamera()
        let (_, sight) = await call(camera)
        sight.toggleLight()
        XCTAssertFalse(sight.lit)
        sight.toggle()
        await until { sight.hasLight }
        sight.toggleLight()
        XCTAssertTrue(sight.lit)
        sight.close()
        XCTAssertFalse(sight.lit)
        XCTAssertEqual(camera.story, ["opened", "lit", "closed"])
    }
}
