import HimawariChat
import HimawariListen
import HimawariManage

extension PhoneCallDoor {
    @MainActor
    static func through(_ model: AppModel, listening: @escaping @MainActor @Sendable () -> ListeningController? = { nil }) -> PhoneCallDoor {
        PhoneCallDoor(actions: .through(model.api, confirmKey: model.confirmKey)) {
            PhoneCallAudio(
                makeRoom: { await listening()?.stepAsideForCall() },
                giveRoomBack: { await listening()?.comeBackAfterCall() }
            )
        }
    }
}
