import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

private actor SlowStartChannel: BrowserLiveChannel {
    private(set) var arrived: [BrowserLiveCommand] = []
    private(set) var isOpen = false

    func send(_ command: BrowserLiveCommand) async throws {
        if case .press(.down, _, _) = command { try await Task.sleep(for: .milliseconds(50)) }
        arrived.append(command)
    }

    func receive() async throws -> BrowserLiveEvent? {
        isOpen = true
        try await Task.sleep(for: .seconds(3600))
        return nil
    }

    nonisolated func close() {}
}

@MainActor
struct BrowserLiveOrderTests {
    @Test(.timeLimit(.minutes(2))) func whatTheFingerDoesReachesThePageInTheOrderItHappened() async throws {
        let channel = SlowStartChannel()
        let model = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, takeOver: false),
            connect: { _, _ in channel },
            handBack: nil
        )
        let running = Task { await model.run(size: BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)) }
        defer { running.cancel() }
        while await !channel.isOpen { try await Task.sleep(for: .milliseconds(5)) }
        await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
        let moves: [BrowserLiveCommand] = (1...40).map { .press(.move, x: Double($0) / 100, y: 0.5) }
        let finger: [BrowserLiveCommand] = [.press(.down, x: 0, y: 0.5)] + moves + [.press(.up, x: 0.4, y: 0.5)]
        var lastTouch: Task<Void, Never>?
        for command in finger {
            guard case let .press(phase, x, y) = command else { continue }
            lastTouch = model.inOrder { await $0.press(phase, x: x, y: y) }
        }
        await lastTouch?.value
        #expect(await channel.arrived.filter(\.isPress) == finger)
    }
}

private extension BrowserLiveCommand {
    var isPress: Bool {
        if case .press = self { true } else { false }
    }
}
