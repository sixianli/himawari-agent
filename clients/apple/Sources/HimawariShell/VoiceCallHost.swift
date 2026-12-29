#if os(iOS)
import HimawariChat
import HimawariCore
import HimawariListen
import HimawariListenUI
import HimawariManage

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

    init(api: DeviceAPI, chat: ChatStore, actions: DeviceActionsModel) {
        let room = VoiceCallRoom()
        self.room = room
        let conversation = VoiceConversation(
            connect: { threadId, callId in try await api.voiceCall(threadId: threadId, callId: callId) },
            usage: { try await api.voiceUsage() },
            gear: {
                VoiceCallAudio(
                    likeness: room.listening?.ownerLikeness(),
                    makeRoom: { [weak room] in room?.listening?.stepAsideForCall() },
                    giveRoomBack: { [weak room] in await room?.listening?.comeBackAfterCall() }
                )
            }
        )
        conversation.say = { [weak chat] words, threadId in await chat?.send(words, in: threadId, spoken: true) }
        self.conversation = conversation
        card = VoiceCallLiveCard(
            call: conversation,
            status: { [weak chat, weak actions] in
                conversation.status(
                    working: conversation.threadId.flatMap { chat?.isAnswering(in: $0) } ?? false,
                    ownerAwaited: (actions?.waitingCount ?? 0) > 0
                )
            },
            surface: VoiceCallLockScreen()
        )
        VoiceCallCommandCenter.shared.handler = { [weak conversation] command in
            guard let conversation, conversation.active else { return await VoiceCallCommandCenter.endSystemActivities() }
            switch command {
            case .mute: conversation.mute(true)
            case .unmute: conversation.mute(false)
            case .end: conversation.hangUp()
            }
        }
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
