import Foundation
import HimawariCore
import Observation

public typealias BrowserLiveConnect = @Sendable (_ threadId: String, _ browser: BrowserProfile, _ size: BrowserLiveSize) async throws -> BrowserLiveChannel
public typealias BrowserHandBack = @MainActor (_ runId: String) async -> Void

@MainActor
@Observable
public final class BrowserLiveModel {
    public enum Phase: Equatable {
        case connecting
        case live
        case ended(String)
    }

    public enum Notice: Equatable {
        case controlEnding(Int)
        case timeLimit
        case takenElsewhere
        case refused(String)
    }

    public private(set) var phase: Phase = .connecting
    public private(set) var frame: BrowserLiveFrame?
    public private(set) var mode: BrowserLiveMode = .view
    public private(set) var notice: Notice?
    public private(set) var url: String?

    public let opening: BrowserLiveOpening
    @ObservationIgnored private let connect: BrowserLiveConnect
    @ObservationIgnored private let handBack: BrowserHandBack?
    @ObservationIgnored private var channel: BrowserLiveChannel?
    @ObservationIgnored private var wantsTakeOver: Bool

    public init(opening: BrowserLiveOpening, connect: @escaping BrowserLiveConnect, handBack: BrowserHandBack?) {
        self.opening = opening
        self.connect = connect
        self.handBack = handBack
        wantsTakeOver = opening.takeOver
    }

    public static let onMacReason = "BROWSER_ON_MAC_CHROME"

    public var onMac: Bool { phase == .ended(Self.onMacReason) }

    public var ended: Bool {
        if case .ended = phase { true } else { false }
    }

    public var host: String? {
        url.flatMap { URL(string: $0)?.host }
    }

    public func run(size: BrowserLiveSize) async {
        phase = .connecting
        let channel: BrowserLiveChannel
        do {
            channel = try await connect(opening.threadId, opening.browser, size)
        } catch {
            phase = .ended(Self.reason(error))
            return
        }
        self.channel = channel
        defer {
            channel.close()
            if self.channel === channel { self.channel = nil }
        }
        do {
            while !Task.isCancelled {
                guard let event = try await channel.receive() else {
                    if !ended { finish("closed") }
                    return
                }
                await apply(event, on: channel)
                if ended { return }
            }
        } catch {
            finish(Self.reason(error))
        }
    }

    func apply(_ event: BrowserLiveEvent, on channel: BrowserLiveChannel) async {
        switch event {
        case let .ready(mode, url):
            phase = .live
            self.mode = mode
            self.url = url ?? self.url
            if wantsTakeOver {
                wantsTakeOver = false
                try? await channel.send(.control(.takeover))
            }
        case let .frame(frame):
            phase = .live
            self.frame = frame
            if !frame.url.isEmpty { url = frame.url }
            try? await channel.send(.ack)
        case let .control(mode, _, reason):
            self.mode = mode
            switch reason {
            case "time_limit":
                notice = .timeLimit
                await returnToHimawari()
            case "taken_elsewhere":
                notice = .takenElsewhere
            default:
                if mode == .takeover { notice = nil }
            }
        case let .controlEnding(seconds):
            notice = .controlEnding(seconds)
        case let .refused(reason):
            notice = .refused(reason)
        case let .ended(reason):
            finish(reason)
        }
    }

    public func takeOver() async {
        notice = nil
        try? await channel?.send(.control(.takeover))
    }

    public func giveBack() async {
        try? await channel?.send(.control(.view))
        mode = .view
        await returnToHimawari()
    }

    private func returnToHimawari() async {
        if let runId = opening.runId, let handBack { await handBack(runId) }
    }

    public func tap(x: Double, y: Double) async {
        guard mode == .takeover else { return }
        try? await channel?.send(.tap(x: x, y: y))
    }

    public func scroll(x: Double, y: Double, dx: Double, dy: Double) async {
        guard mode == .takeover else { return }
        try? await channel?.send(.scroll(x: x, y: y, dx: dx, dy: dy))
    }

    public func type(_ text: String) async {
        guard mode == .takeover, !text.isEmpty else { return }
        try? await channel?.send(.text(text))
    }

    public func press(_ key: BrowserLiveKey) async {
        guard mode == .takeover else { return }
        try? await channel?.send(.key(key))
    }

    public func resize(_ size: BrowserLiveSize) async {
        try? await channel?.send(.frame(size))
    }

    public func close() {
        channel?.close()
        channel = nil
    }

    private func finish(_ reason: String) {
        mode = .view
        phase = .ended(reason)
    }

    static func reason(_ error: Error) -> String {
        if let device = error as? DeviceAPIError, case let .server(status, code, _, _) = device {
            return code ?? "HTTP_\(status)"
        }
        return "CONNECTION_FAILED"
    }
}
