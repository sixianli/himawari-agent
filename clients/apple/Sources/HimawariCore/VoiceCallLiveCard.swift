import Foundation
import Observation

public struct VoiceCallLiveState: Codable, Hashable, Sendable {
    public var status: VoiceStatus
    public var startedAt: Date
    public var seesScreen: Bool

    public init(status: VoiceStatus, startedAt: Date, seesScreen: Bool = false) {
        self.status = status
        self.startedAt = startedAt
        self.seesScreen = seesScreen
    }

    public init(from decoder: any Decoder) throws {
        let kept = try decoder.container(keyedBy: CodingKeys.self)
        status = try kept.decode(VoiceStatus.self, forKey: .status)
        startedAt = try kept.decode(Date.self, forKey: .startedAt)
        seesScreen = try kept.decodeIfPresent(Bool.self, forKey: .seesScreen) ?? false
    }

    public var muted: Bool { status == .muted }
}

@MainActor
public protocol VoiceCallLiveSurface {
    func show(_ state: VoiceCallLiveState, staleAt: Date) async
    func end() async
}

@MainActor
public final class VoiceCallLiveCard {
    public nonisolated static let staleAfter: TimeInterval = 180

    private let call: VoiceConversation
    private let status: @MainActor () -> VoiceStatus
    private let surface: any VoiceCallLiveSurface
    private let refreshEvery: Duration
    private let now: @Sendable () -> Date
    private var watching: Task<Void, Never>?
    private var refreshing: Task<Void, Never>?
    private var shown: VoiceCallLiveState?
    private var cleared = false

    public init(
        call: VoiceConversation,
        status: @escaping @MainActor () -> VoiceStatus,
        surface: any VoiceCallLiveSurface,
        refreshEvery: Duration = .seconds(60),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.call = call
        self.status = status
        self.surface = surface
        self.refreshEvery = refreshEvery
        self.now = now
        let states = Observations { [call, status] in
            call.startedAt.map { VoiceCallLiveState(status: status(), startedAt: $0, seesScreen: call.sight?.sharesScreen ?? false) }
        }
        watching = Task { [weak self] in
            for await state in states {
                guard let self else { return }
                await self.follow(state)
            }
        }
    }

    deinit {
        watching?.cancel()
        refreshing?.cancel()
    }

    private func follow(_ state: VoiceCallLiveState?) async {
        guard state != shown || !cleared else { return }
        let began = shown == nil
        shown = state
        cleared = true
        guard let state else {
            refreshing?.cancel()
            refreshing = nil
            await surface.end()
            return
        }
        await show(state)
        if began { keepFresh() }
    }

    private func show(_ state: VoiceCallLiveState) async {
        await surface.show(state, staleAt: now().addingTimeInterval(Self.staleAfter))
    }

    private func keepFresh() {
        refreshing?.cancel()
        let refreshEvery = refreshEvery
        refreshing = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: refreshEvery)
                guard !Task.isCancelled, let self, let shown = self.shown else { return }
                await self.show(shown)
            }
        }
    }
}
