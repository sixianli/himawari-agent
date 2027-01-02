#if os(iOS)
import ActivityKit
import Foundation
import HimawariCore
import HimawariListenUI

@MainActor
public final class VoiceCallLockScreen: VoiceCallLiveSurface {
    private var shownId: String?

    private let isHidden: @MainActor () -> Bool

    public init(isHidden: @escaping @MainActor () -> Bool = { false }) {
        self.isHidden = isHidden
    }

    public func show(_ state: VoiceCallLiveState, staleAt: Date) async {
        if let shownId {
            await Self.update(id: shownId, state: state, staleAt: staleAt)
            return
        }
        guard !isHidden(), ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        shownId = (try? Activity.request(attributes: VoiceCallAttributes(), content: ActivityContent(state: state, staleDate: staleAt)))?.id
    }

    public func end() async {
        shownId = nil
        await VoiceCallActivities.endAll()
    }

    private nonisolated static func update(id: String, state: VoiceCallLiveState, staleAt: Date) async {
        guard let activity = Activity<VoiceCallAttributes>.activities.first(where: { $0.id == id }) else { return }
        await activity.update(ActivityContent(state: state, staleDate: staleAt))
    }
}
#endif
