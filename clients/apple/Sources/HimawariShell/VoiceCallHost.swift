#if os(iOS)
import Foundation
import HimawariChat
import HimawariCore
import HimawariListen
import HimawariListenUI
import UIKit

@MainActor
final class VoiceCallHost {
    let conversation: VoiceConversation
    let standby: StandbyController
    let listening: ListeningController
    private let card: VoiceCallLiveCard
    private let lockScreen: StandbyLockScreen

    init(api: DeviceAPI, chat: ChatStore, mainThread: @escaping @MainActor () -> String?, allowed: @escaping @MainActor () -> Bool) {
        let standby = StandbyController(api: api)
        let listening = ListeningController(api: api, standby: standby)
        self.standby = standby
        self.listening = listening
        let conversation = VoiceConversation(
            connect: { threadId, callId in try await api.voiceCall(threadId: threadId, callId: callId) },
            gear: {
                VoiceCallAudio(
                    likeness: listening.ownerLikeness(),
                    makeRoom: { await listening.stepAsideForCall() },
                    giveRoomBack: { await listening.comeBackAfterCall() }
                )
            },
            sight: CallSight(server: api, camera: { SightCamera() }, screen: SightScreen.offered, takeFirstTime: Self.takeFirstTime)
        )
        listening.endCall = { [weak conversation] in await conversation?.hangUpAndWait() }
        standby.likeness = { [weak listening] in listening?.ownerLikeness() }
        standby.startCall = { [weak conversation] gear in
            guard allowed(), let conversation, !conversation.active, let threadId = mainThread() else { return false }
            conversation.start(in: threadId, with: gear)
            return true
        }
        conversation.say = { [weak chat] words, threadId in await chat?.send(words, in: threadId, spoken: true) }
        self.conversation = conversation
        card = VoiceCallLiveCard(
            call: conversation,
            status: { conversation.status },
            surface: VoiceCallLockScreen(isHidden: { [weak standby] in standby?.inCall ?? false })
        )
        let lockScreen = StandbyLockScreen { [weak standby, weak conversation] in
            standby?.liveState(call: conversation.flatMap { $0.active ? $0.status : nil })
        }
        self.lockScreen = lockScreen
        standby.onAlive = { [weak lockScreen] in await lockScreen?.stayFresh() }
        standby.onForward = { [weak lockScreen] in await lockScreen?.cameForward() }
        StandbyCommandCenter.shared.commands = StandbyCommandCenter.Commands(
            talk: { [weak standby, weak conversation] in
                guard let standby, let conversation else { return false }
                guard !conversation.active else { return true }
                if await standby.talk() { return true }
                guard allowed(), UIApplication.shared.applicationState != .background, let threadId = mainThread() else { return false }
                conversation.start(in: threadId)
                return true
            },
            resume: { [weak standby] in standby?.resume() }
        )
        VoiceCallCommandCenter.shared.handler = { [weak conversation] command in
            guard let conversation, conversation.active else { return await VoiceCallCommandCenter.endSystemActivities() }
            switch command {
            case .mute: conversation.mute(true)
            case .unmute: conversation.mute(false)
            case .stopShowing: conversation.sight?.close()
            case .end: conversation.hangUp()
            }
        }
    }

    private static let shownBefore = "sight.shownBefore"

    private static func takeFirstTime() -> Bool {
        guard !UserDefaults.standard.bool(forKey: shownBefore) else { return false }
        UserDefaults.standard.set(true, forKey: shownBefore)
        return true
    }

    func close() {
        conversation.hangUp()
        VoiceCallCommandCenter.shared.handler = nil
        StandbyCommandCenter.shared.commands = nil
        listening.stop()
        standby.close()
        Task { await VoiceCallCommandCenter.endSystemActivities() }
    }
}
#endif
