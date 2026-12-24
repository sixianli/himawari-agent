import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

private actor SlowStartChannel: BrowserLiveChannel {
    private(set) var arrived: [BrowserLiveCommand] = []

    func send(_ command: BrowserLiveCommand) async throws {
        if case .press(.down, _, _) = command { try await Task.sleep(for: .milliseconds(50)) }
        arrived.append(command)
    }

    func receive() async throws -> BrowserLiveEvent? {
        try await Task.sleep(for: .seconds(3600))
        return nil
    }

    nonisolated func close() {}
}

@MainActor
struct BrowserLiveOrderTests {
    @Test func whatTheFingerDoesReachesThePageInTheOrderItHappened() async throws {
        let channel = SlowStartChannel()
        let model = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, browser: .public, takeOver: false),
            connect: { _, _, _ in channel },
            handBack: nil
        )
        let running = Task { await model.run(size: BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)) }
        defer { running.cancel() }
        try await Task.sleep(for: .milliseconds(50))
        await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
        let moves: [BrowserLiveCommand] = (1...40).map { .press(.move, x: Double($0) / 100, y: 0.5) }
        let finger: [BrowserLiveCommand] = [.press(.down, x: 0, y: 0.5)] + moves + [.press(.up, x: 0.4, y: 0.5)]
        for command in finger {
            guard case let .press(phase, x, y) = command else { continue }
            model.inOrder { await model.press(phase, x: x, y: y) }
        }
        let deadline = Date().addingTimeInterval(5)
        while await channel.arrived.count(where: \.isPress) < finger.count, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(await channel.arrived.filter(\.isPress) == finger)
    }
}

private extension BrowserLiveCommand {
    var isPress: Bool {
        if case .press = self { true } else { false }
    }
}
