#if DEBUG
import Foundation
import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariListenUI
import HimawariManage
import SwiftUI

enum DemoVoiceMoment {
    case entry
    case connecting
    case thinking
    case toldToLeave
    case cut
    case someoneElse
    case working
    case asking
    case reconnecting
    case longCall
    case camera
    case screen
}

struct DemoVoiceChat: View {
    let moment: DemoVoiceMoment
    @State private var store: ChatStore
    @State private var actions = DeviceActionsModel.demoHeldFile()
    @State private var files = FileChangesDemo.heldStore()
    @State private var call: VoiceConversation

    init(moment: DemoVoiceMoment) {
        self.moment = moment
        let state = switch moment {
        case .working: DemoChatFixtures.writingFile()
        case .asking: DemoChatFixtures.heldFile()
        case .entry, .connecting, .thinking, .toldToLeave, .someoneElse, .reconnecting, .longCall, .camera, .screen: DemoChatFixtures.answered()
        case .cut: DemoChatFixtures.answered(stoppedReading: true)
        }
        _store = State(initialValue: .demo(state))
        _call = State(initialValue: DemoCallStage(moment: moment).conversation())
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatCall, call)
            .environment(\.chatSightPicture) { _ in AnyView(DemoSight()) }
            .environment(\.chatAttachLimits, .demo)
            .environment(\.chatStopRun, { _, _ in })
            .environment(\.chatAwaitingOwner, moment == .asking ? 1 : 0)
            .environment(\.chatApprovalCard, approvalCard)
            .environment(\.chatApprovalRuns, moment == .asking ? Set(actions.pending.map(\.intent.runId)) : [])
            .environment(\.heldFileStore, files)
            .task { if moment != .entry { call.start(in: DemoChatFixtures.osakaThreadId) } }
    }

    private var approvalCard: (@MainActor (String, @escaping () -> Void, @escaping () -> Void) -> AnyView)? {
        guard moment == .asking else { return nil }
        return { [actions] runId, openList, _ in
            AnyView(InlineApprovalCard(model: actions, runId: runId, openList: openList, openSignIn: nil))
        }
    }
}

struct DemoVoiceLockScreen: View {
    let clock: Date

    var body: some View {
        LockScreenBackdrop(clock: clock) {
            VStack(spacing: DesignTokens.Size.rowGap) {
                card(.listening)
                card(.muted)
                VoiceScreenCard(startedAt: clock.addingTimeInterval(-252), now: clock) { word in
                    Button {} label: { word }
                } end: { word in
                    Button {} label: { word }
                }
                .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
            }
        }
    }

    private func card(_ status: VoiceStatus) -> some View {
        VoiceCallCard(state: VoiceCallLiveState(status: status, startedAt: clock.addingTimeInterval(-252)), now: clock) { icon in
            Button {} label: { icon }
        } end: { icon in
            Button {} label: { icon }
        }
        .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }
}

private final class DemoCallStage: Sendable {
    private static let longCall: [(asked: String, answered: String?)] = [
        ("周日早上去箱根，几点走比较好", "八点二十从新宿坐特急，九点四十五到箱根汤本，人还不多。"),
        ("再早一点呢", "再早是七点，八点半左右到，不过缆车九点才开，到了要等。"),
        ("那就八点二十吧", "好，那就八点二十这班。要我看看还有没有座吗？"),
        ("要", "我去查一下，查到告诉你。"),
        ("对了 山上冷不冷", "周日大涌谷大约两度，风大，穿厚一点，带副手套。"),
        ("嗯 那家温泉几点能泡", "你收藏的那家十点开门，不过夜的客人下午三点以前都能泡。"),
        ("行", nil),
    ]
    private let moment: DemoVoiceMoment
    private let gear = DemoCallGear()
    private let dials = DemoDials()

    init(moment: DemoVoiceMoment) { self.moment = moment }

    @MainActor
    func conversation() -> VoiceConversation {
        VoiceConversation(
            connect: { [self] _, _ in try await dial() },
            gear: { [gear] in gear },
            sight: CallSight(
                server: DemoEyes(),
                camera: { DemoCamera(.camera) },
                screen: screen,
                takeFirstTime: { [moment] in moment == .camera },
                reminderSeconds: 20
            )
        )
    }

    @MainActor
    private var screen: (@MainActor () -> CallCamera)? {
        guard moment == .screen else { return nil }
        return { DemoCamera(.screen) }
    }

    private func dial() async throws -> VoiceCallChannel {
        let number = await dials.next()
        let channel = DemoCallChannel()
        switch moment {
        case .connecting:
            channel.say(.state(live: false))
        case .reconnecting:
            guard number == 1 else { throw URLError(.notConnectedToInternet) }
            channel.say(.state(live: true))
            Task { [self] in
                await heard("周六去大阪要不要带伞")
                channel.close()
            }
        case .entry:
            channel.say(.state(live: true))
        case .thinking:
            channel.say(.state(live: true))
            Task { [self] in
                await heard("周日呢，要不要带伞")
                channel.say(.state(live: true, now: .thinking))
            }
        case .toldToLeave:
            channel.say(.state(live: true))
            Task { [self] in
                await heard("没事了，你退下吧")
                channel.say(.state(live: true, now: .thinking))
                try? await Task.sleep(for: .seconds(3))
                channel.say(.ended(.owner))
            }
        case .cut:
            channel.say(.state(live: true))
            Task { [self] in
                await heard("我周六去大阪，要不要带伞")
                channel.say(.speaking(reply: 1, readsMessageId: nil))
                channel.say(.saying(reply: 1, text: "大阪周六多云，下午可能有小雨，带一把"))
                try? await Task.sleep(for: .milliseconds(300))
                channel.say(.stop(reply: 1))
                await heard("等一下，是周日")
            }
        case .someoneElse:
            channel.say(.state(live: true))
            Task { [self] in
                await heard("我周六去大阪，要不要带伞")
                channel.say(.speaking(reply: 1, readsMessageId: nil))
                channel.say(.saying(reply: 1, text: "大阪周六多云，下午可能有小雨，带一把折叠伞就够了。"))
                try? await Task.sleep(for: .milliseconds(300))
                gear.heardSomeoneElse("改成周日吧", lasting: 2_000)
            }
        case .longCall:
            channel.say(.state(live: true))
            Task { [self] in
                for (reply, turn) in Self.longCall.enumerated() {
                    await heard(turn.asked)
                    guard let answered = turn.answered else { continue }
                    channel.say(.speaking(reply: reply + 1, readsMessageId: nil))
                    channel.say(.saying(reply: reply + 1, text: answered))
                    channel.say(.said(reply: reply + 1))
                    try? await Task.sleep(for: .milliseconds(200))
                }
                channel.say(.state(live: true, now: .working("在查周日早上的特急还有没有座")))
            }
        case .camera:
            channel.say(.state(live: true, sees: true))
            Task { [self] in await heard("我家水龙头漏水，你帮我看看") }
        case .screen:
            channel.say(.state(live: true, sees: true))
            Task { [self] in await heard("这个水费的表，我不会填") }
        case .working:
            channel.say(.state(live: true, now: .working("写大阪两天的行程")))
        case .asking:
            channel.say(.state(live: true, now: .asking))
        }
        return channel
    }

    private func heard(_ words: String) async {
        try? await Task.sleep(for: .milliseconds(200))
        gear.heard(words, lasting: 2_000)
        try? await Task.sleep(for: .milliseconds(200))
    }
}

private struct DemoSight: View {
    var body: some View {
        LinearGradient(colors: [.brown, .gray, .black], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

private struct DemoEyes: LivePictureServer {
    func secrets(in lines: [PictureLine], of picture: LivePicture, callId: String) async throws -> [PictureArea] { [] }
    func show(_ jpeg: Data, label: LivePictureLabel) async throws {}
}

private final class DemoCamera: CallCamera, @unchecked Sendable {
    let pictures: AsyncStream<LivePicture>
    let source: SightSource
    let hasLight = true
    private let lens: AsyncStream<LivePicture>.Continuation

    init(_ source: SightSource) {
        self.source = source
        (pictures, lens) = AsyncStream.makeStream(of: LivePicture.self)
    }

    func mayLook() async -> Bool { true }
    func open() async throws { lens.yield(DemoPicture()) }
    func light(_ on: Bool) {}
    func close() { lens.finish() }
}

private struct DemoPicture: LivePicture {
    let takenAt = Date()
    let width = 1080
    let height = 966
    let scale = 1.0
    let up = PictureSide.up
    let glimpse = PictureGlimpse(shades: [UInt8](repeating: 120, count: PictureGlimpse.side * PictureGlimpse.side))!
    func readWords() async throws -> [PictureLine] { [] }
    func jpeg(covering areas: [PictureArea]) throws -> Data { Data() }
}

private actor DemoDials {
    private var count = 0

    func next() -> Int {
        count += 1
        return count
    }
}

private final class DemoCallGear: VoiceCallGear, VoiceCallSpeaker, VoiceSpeech, @unchecked Sendable {
    let captured: AsyncStream<VoiceCaptured>
    let news: AsyncStream<VoiceGearNews>
    private let microphone: AsyncStream<VoiceCaptured>.Continuation
    private let tell: AsyncStream<VoiceGearNews>.Continuation
    private let lock = NSLock()
    private var capturedMs = 0

    init() {
        (captured, microphone) = AsyncStream.makeStream(of: VoiceCaptured.self)
        (news, tell) = AsyncStream.makeStream(of: VoiceGearNews.self)
    }

    var speaker: VoiceCallSpeaker { self }
    var speech: VoiceSpeech { self }

    func heard(_ words: String, lasting milliseconds: Int) {
        let from = lock.withLock {
            defer { capturedMs += milliseconds }
            return capturedMs
        }
        microphone.yield(.sound(Data(count: milliseconds * VoiceCallLine.micBytesPerMs)))
        microphone.yield(.heard(VoiceHeard(fromMs: from, toMs: from + milliseconds, text: words, isFinal: true)))
    }

    func heardSomeoneElse(_ words: String, lasting milliseconds: Int) {
        let from = lock.withLock {
            defer { capturedMs += milliseconds }
            return capturedMs
        }
        microphone.yield(.sound(Data(count: milliseconds * VoiceCallLine.micBytesPerMs)))
        microphone.yield(.ignored(VoiceIgnored(fromMs: from, toMs: from + milliseconds, text: words)))
    }

    func mayListen() async -> Bool { true }
    func open() async throws {}
    func settle(throughMs: Int) {}
    func mute(_ muted: Bool) {}
    func levels() -> [Double] { [0.3, 0.55, 0.8, 0.45, 1] }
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

private final class DemoCallChannel: VoiceCallChannel, @unchecked Sendable {
    private let arrivals: AsyncStream<VoiceCallNews>
    private let server: AsyncStream<VoiceCallNews>.Continuation

    init() { (arrivals, server) = AsyncStream.makeStream(of: VoiceCallNews.self) }

    func say(_ news: VoiceCallNews) { server.yield(news) }

    func send(_ frame: VoiceCallFrame) async throws {
        if frame == .end { say(.ended(.owner)) }
    }

    func send(sound: Data) async throws {}

    func receive() async throws -> VoiceCallNews? {
        for await arrival in arrivals { return arrival }
        return nil
    }

    func close() { server.finish() }
}
#endif
