#if os(iOS)
import Foundation
import HimawariChat
import HimawariCore
import HimawariListen
import HimawariListenUI

@MainActor
final class VoiceCallHost {
    let conversation: VoiceConversation
    private let room: VoiceCallRoom
    private let card: VoiceCallLiveCard

    var listening: ListeningController? {
        get { room.listening }
        set {
            room.listening = newValue
            newValue?.endCall = { [weak conversation] in await conversation?.hangUpAndWait() }
        }
    }

    init(api: DeviceAPI, chat: ChatStore) {
        let room = VoiceCallRoom()
        self.room = room
        let conversation = VoiceConversation(
            connect: { threadId, callId in try await api.voiceCall(threadId: threadId, callId: callId) },
            gear: {
                VoiceCallAudio(
                    likeness: room.listening?.ownerLikeness(),
                    makeRoom: { [weak room] in room?.listening?.stepAsideForCall() },
                    giveRoomBack: { [weak room] in await room?.listening?.comeBackAfterCall() }
                )
            },
            sight: CallSight(server: api, camera: { SightCamera() }, screen: Self.screen, takeFirstTime: Self.takeFirstTime)
        )
        conversation.say = { [weak chat] words, threadId in await chat?.send(words, in: threadId, spoken: true) }
        self.conversation = conversation
        card = VoiceCallLiveCard(
            call: conversation,
            status: { conversation.status },
            surface: VoiceCallLockScreen()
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

    private static var screen: (@MainActor () -> CallCamera)? {
        #if canImport(ScreenCaptureKit)
        guard #available(iOS 27.0, *) else { return nil }
        return { SightScreen() }
        #else
        return nil
        #endif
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
        Task { await VoiceCallCommandCenter.endSystemActivities() }
    }
}

@MainActor
private final class VoiceCallRoom {
    weak var listening: ListeningController?
}
#endif
