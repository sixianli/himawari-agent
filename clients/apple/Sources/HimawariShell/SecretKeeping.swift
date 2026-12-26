import HimawariChat
import HimawariCore
import HimawariDesign
import HimawariManage
import SwiftUI

@MainActor
public enum SecretKeeping {
    public static func sheet(api: DeviceAPI, confirmKey: DeviceKeySigner, threadId: String? = nil, actions: DeviceActionsModel? = nil) -> KeepsSecret {
        { password, kept, close in
            AnyView(HeldPasswordCard(api: api, confirmKey: confirmKey, threadId: threadId, actions: actions, password: password, kept: kept, close: close).roomOnMac())
        }
    }
}

private struct HeldPasswordCard: View {
    let api: DeviceAPI
    let confirmKey: DeviceKeySigner
    let threadId: String?
    let actions: DeviceActionsModel?
    let password: String
    let kept: @MainActor (PasswordSaid) -> Void
    let close: @MainActor () -> Void
    @State private var waiting: PendingApproval?
    @Environment(\.openBrowserLive) private var openBrowserLive

    init(api: DeviceAPI, confirmKey: DeviceKeySigner, threadId: String?, actions: DeviceActionsModel?, password: String, kept: @escaping @MainActor (PasswordSaid) -> Void, close: @escaping @MainActor () -> Void) {
        self.api = api
        self.confirmKey = confirmKey
        self.threadId = threadId
        self.actions = actions
        self.password = password
        self.kept = kept
        self.close = close
        _waiting = State(initialValue: threadId.flatMap { actions?.passwordAsk(in: $0) })
    }

    var body: some View {
        if let waiting, let actions, let card = AskedPasswordCard(model: actions, ask: PasswordAsk(approval: waiting, takeOver: takeOver(waiting)), password: password, filled: kept, close: close) {
            card
        } else {
            PasswordCard(use: .vault, password: password, close: close) { entry in
                if let refusal = await PasswordKeeper.keep(entry, api: api, confirmKey: confirmKey) { return refusal }
                if let threadId {
                    kept(await api.say(.saved, in: threadId))
                } else {
                    kept(PasswordSaid(outcome: .saved, inChat: false))
                }
                return nil
            }
        }
    }

    private func takeOver(_ approval: PendingApproval) -> (@MainActor () -> Void)? {
        guard let openBrowserLive, let opening = BrowserLiveOpening(takingOver: approval) else { return nil }
        return { openBrowserLive(opening) }
    }
}
