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
    case phoneOnly
    case cut
    case someoneElse
    case working
    case asking
    case reconnecting
    case usedUp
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
        case .entry, .connecting, .phoneOnly, .cut, .someoneElse, .reconnecting, .usedUp: DemoChatFixtures.answered()
        }
        _store = State(initialValue: .demo(state))
        _call = State(initialValue: DemoCallStage(moment: moment).conversation())
    }

    var body: some View {
        ChatView(store: store, threadId: DemoChatFixtures.osakaThreadId)
            .environment(\.chatCall, call)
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
    private let moment: DemoVoiceMoment
    private let gear = DemoCallGear()
    private let dials = DemoDials()

    init(moment: DemoVoiceMoment) { self.moment = moment }

    @MainActor
    func conversation() -> VoiceConversation {
        VoiceConversation(
            connect: { [self] _, _ in try await dial() },
            usage: { VoiceUsage(spokenSeconds: 23_040, leftSeconds: 0, usedMicros: 30_000_000, creditMicros: 30_000_000, usedUp: true, resetsAt: "") },
            gear: { [gear] in gear }
        )
    }

    private func dial() async throws -> VoiceCallChannel {
        let number = await dials.next()
        let channel = DemoCallChannel()
        switch moment {
        case .connecting:
            channel.say(.state(live: false))
        case .usedUp:
            channel.say(.ended(.credit))
        case .reconnecting:
            guard number == 1 else { throw URLError(.notConnectedToInternet) }
            channel.say(.state(live: true))
            Task { [self] in
                await heard("周六去大阪要不要带伞")
                channel.close()
            }
        case .entry:
            Task {
                channel.say(.state(live: true, voice: .phone(why: nil)))
                try? await Task.sleep(for: .seconds(4))
                channel.say(.state(live: true))
            }
        case .phoneOnly:
            channel.say(.state(live: true, voice: .phone(why: .unreachable)))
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
        case .working, .asking:
            channel.say(.state(live: true))
        }
        return channel
    }

    private func heard(_ words: String) async {
        try? await Task.sleep(for: .milliseconds(200))
        gear.heard(words, lasting: 2_000)
        try? await Task.sleep(for: .milliseconds(200))
    }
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
    private let arrivals: AsyncStream<VoiceCallArrival>
    private let server: AsyncStream<VoiceCallArrival>.Continuation

    init() { (arrivals, server) = AsyncStream.makeStream(of: VoiceCallArrival.self) }

    func say(_ news: VoiceCallNews) { server.yield(.news(news)) }

    func send(_ frame: VoiceCallFrame) async throws {
        if frame == .end { say(.ended(.owner)) }
    }

    func send(sound: Data) async throws {}

    func receive() async throws -> VoiceCallArrival? {
        for await arrival in arrivals { return arrival }
        return nil
    }

    func close() { server.finish() }
}
#endif
