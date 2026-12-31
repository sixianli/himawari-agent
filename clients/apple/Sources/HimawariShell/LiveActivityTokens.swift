#if os(iOS)
import ActivityKit
import Foundation
import HimawariCore
import HimawariListenUI

protocol ServerStartedActivity: ActivityAttributes {
    static var startSlot: PushSlot { get }
    var slot: PushSlot { get }
}

extension BackgroundWorkAttributes: ServerStartedActivity {
    static var startSlot: PushSlot { .backgroundWorkStart }
    var slot: PushSlot { .backgroundWork(subthreadId) }
}

extension PhoneCallAttributes: ServerStartedActivity {
    static var startSlot: PushSlot { .phoneCallStart }
    var slot: PushSlot { .phoneCall(callId) }
}

@MainActor
enum LiveActivityTokens {
    private static var watching: [Task<Void, Never>] = []

    static func watch(_ sync: PushTokenSync) {
        guard watching.isEmpty else { return }
        watching = [
            Task { await watch(BackgroundWorkAttributes.self, sync) },
            Task { await watch(PhoneCallAttributes.self, sync) },
        ]
    }

    private nonisolated static func watch<Attributes: ServerStartedActivity>(_ kind: Attributes.Type, _ sync: PushTokenSync) async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                for await token in Activity<Attributes>.pushToStartTokenUpdates {
                    await sync.tokenArrived(token, for: Attributes.startSlot)
                }
            }
            group.addTask {
                for await activity in Activity<Attributes>.activityUpdates {
                    follow(kind, id: activity.id, slot: activity.attributes.slot, sync: sync)
                }
            }
            for activity in Activity<Attributes>.activities {
                follow(kind, id: activity.id, slot: activity.attributes.slot, sync: sync)
            }
        }
    }

    private nonisolated static func follow<Attributes: ServerStartedActivity>(_ kind: Attributes.Type, id: String, slot: PushSlot, sync: PushTokenSync) {
        Task {
            guard let activity = activity(kind, id: id) else { return }
            for await token in activity.pushTokenUpdates {
                await sync.tokenArrived(token, for: slot)
            }
        }
        Task {
            guard let activity = activity(kind, id: id) else { return }
            for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
                await sync.activityEnded(slot)
                return
            }
        }
    }

    private nonisolated static func activity<Attributes: ServerStartedActivity>(_ kind: Attributes.Type, id: String) -> Activity<Attributes>? {
        Activity<Attributes>.activities.first { $0.id == id }
    }
}
#endif
