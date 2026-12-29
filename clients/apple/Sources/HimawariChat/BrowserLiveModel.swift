import Foundation
import HimawariCore
import Observation

public typealias BrowserLiveConnect = @Sendable (_ opening: BrowserLiveOpening, _ size: BrowserLiveSize) async throws -> BrowserLiveChannel
public typealias BrowserHandBack = @MainActor (_ opening: BrowserLiveOpening) async -> Void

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
        case notFilled
        case fileTooBig(Int)
        case busy
    }

    public private(set) var phase: Phase = .connecting
    public private(set) var frame: BrowserLiveFrame?
    public private(set) var sight: BrowserSight?
    public private(set) var sightAt: Date?
    public private(set) var mode: BrowserLiveMode = .view
    public private(set) var notice: Notice?
    public private(set) var url: String?
    public private(set) var zoom: Zoom?
    public private(set) var typing = false
    public private(set) var ask: BrowserLiveAsk?
    public private(set) var sending: Sending?
    public private(set) var lacksPage = false

    public struct Sending: Equatable {
        public let id: String
        public let share: Double
    }

    public struct Zoom: Equatable {
        public let box: BrowserLiveBox
        public let serial: Int
    }

    public let opening: BrowserLiveOpening
    @ObservationIgnored private let connect: BrowserLiveConnect
    @ObservationIgnored private let handBack: BrowserHandBack?
    @ObservationIgnored private var channel: BrowserLiveChannel?
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let pause: @Sendable (TimeInterval) async -> Void
    @ObservationIgnored private var wantsTakeOver: Bool
    @ObservationIgnored private var spot: String?
    @ObservationIgnored private var touched = false
    @ObservationIgnored private var size: BrowserLiveSize?
    @ObservationIgnored private var lastTouch: Task<Void, Never>?
    @ObservationIgnored private var leftCard: String?

    public init(
        opening: BrowserLiveOpening,
        connect: @escaping BrowserLiveConnect,
        handBack: BrowserHandBack?,
        now: @escaping @Sendable () -> Date = { Date() },
        pause: @escaping @Sendable (TimeInterval) async -> Void = { seconds in try? await Task.sleep(for: .seconds(seconds)) }
    ) {
        self.opening = opening
        self.connect = connect
        self.handBack = handBack
        self.now = now
        self.pause = pause
        wantsTakeOver = opening.takeOver
        spot = opening.spot
        leftCard = opening.card
    }

    public static let onMacReason = "BROWSER_ON_MAC_CHROME"

    public var onMac: Bool { phase == .ended(Self.onMacReason) }

    public var ended: Bool {
        if case .ended = phase { true } else { false }
    }

    public var host: String? {
        url.flatMap { URL(string: $0)?.host }
    }

    public var ownAddress: URL? {
        let shown = sight?.phase == .shown ? url ?? sight?.url : sight?.url ?? url
        return shown.flatMap { URL(string: $0) }.flatMap { PhonePage.opens($0) ? $0 : nil }
    }

    public func himawariStands(aside standing: BrowserLiveStanding) -> Bool {
        mode == .takeover && (opening.takeOver || sight?.himawariWaits == true || standing.isUnderWay)
    }

    public var waitingSince: Date? {
        guard let sight, let sightAt else { return nil }
        switch sight.phase {
        case .opening: return sightAt.addingTimeInterval(-sight.waited)
        case .shown: return sight.loading.map { sightAt.addingTimeInterval(-$0.waited) }
        case .idle, .unanswered, .failed, .refused, .needsYou: return nil
        }
    }

    func words(at date: Date) -> BrowserSightWords? {
        guard let sight else { return nil }
        return BrowserSightWords(sight, waited: waitingSince.map { max(0, date.timeIntervalSince($0)) } ?? sight.waited)
    }

    public func run(size: BrowserLiveSize) async {
        self.size = size
        keepDriving()
        var failures = 0
        while !Task.isCancelled {
            phase = .connecting
            let watched = await watch(size: self.size ?? size)
            guard !Task.isCancelled else { return }
            switch watched {
            case .over:
                return
            case let .lost(reason, wasLive):
                lacksPage = reason == Self.noPageReason
                guard Self.reconnects(after: reason) || (opening.waitsForBrowser && reason == Self.noPageReason) else {
                    finish(reason)
                    return
                }
                phase = .connecting
                failures = wasLive ? 1 : failures + 1
                keepDriving()
                await pause(DeviceEventStream.backoff(failures: failures))
            }
        }
    }

    private func keepDriving() {
        guard mode == .takeover else { return }
        wantsTakeOver = true
        mode = .view
        leaveDriving()
    }

    private enum Watch {
        case over
        case lost(String, wasLive: Bool)
    }

    private func watch(size: BrowserLiveSize) async -> Watch {
        let channel: BrowserLiveChannel
        do {
            channel = try await connect(opening, size)
        } catch {
            return .lost(Self.reason(error), wasLive: false)
        }
        guard !Task.isCancelled else {
            channel.close()
            return .over
        }
        self.channel?.close()
        self.channel = channel
        return await withTaskCancellationHandler {
            await listen(to: channel)
        } onCancel: {
            channel.close()
        }
    }

    private func listen(to channel: BrowserLiveChannel) async -> Watch {
        defer {
            channel.close()
            if self.channel === channel { self.channel = nil }
        }
        var wasLive = false
        do {
            while true {
                let received = try await channel.receive()
                guard self.channel === channel, !Task.isCancelled else { return .over }
                guard let event = received else {
                    return .lost(Self.closedReason, wasLive: wasLive)
                }
                if opening.waitsForBrowser, event == .ended(reason: Self.noPageReason) {
                    return .lost(Self.noPageReason, wasLive: wasLive)
                }
                await apply(event, on: channel)
                if ended { return .over }
                if phase == .live { wasLive = true }
            }
        } catch {
            guard self.channel === channel else { return .over }
            return .lost(Self.reason(error), wasLive: wasLive)
        }
    }

    public static let noPageReason = "BROWSER_NO_PAGE"
    static let busyReason = "BROWSER_BUSY"
    static let notInControlReason = "BROWSER_NOT_IN_CONTROL"
    static let closedReason = "closed"
    static func preview(of opening: BrowserLiveOpening, keeping shown: BrowserLiveModel?, connect: @escaping BrowserLiveConnect) -> BrowserLiveModel {
        if let shown, shown.opening.threadId == opening.threadId { return shown }
        return BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: opening.threadId, runId: nil, takeOver: false, waitsForBrowser: true),
            connect: connect,
            handBack: nil
        )
    }

    static let connectionFailedReason = "CONNECTION_FAILED"

    static func reconnects(after reason: String) -> Bool {
        if reason == closedReason || reason == connectionFailedReason { return true }
        guard reason.hasPrefix("HTTP_"), let status = Int(reason.dropFirst(5)) else { return false }
        return status >= 500
    }

    func apply(_ event: BrowserLiveEvent, on channel: BrowserLiveChannel) async {
        switch event {
        case let .ready(mode, url):
            phase = .live
            lacksPage = false
            self.mode = mode
            self.url = url ?? self.url
            if wantsTakeOver {
                try? await channel.send(spot.map { .takeOver(spot: $0) } ?? .control(.takeover))
            }
        case let .frame(frame):
            phase = .live
            self.frame = frame
            if !frame.url.isEmpty { url = frame.url }
            try? await channel.send(.ack)
        case let .sight(sight):
            phase = .live
            self.sight = sight
            sightAt = now()
            if !sight.hasPicture { frame = nil }
            if notice == .busy { notice = nil }
        case let .control(mode, _, reason):
            self.mode = mode
            forgetTakingOver()
            if mode == .view { leaveDriving() }
            await askForFrames(on: channel)
            switch reason {
            case "time_limit":
                notice = .timeLimit
                await returnToHimawari()
            case "taken_elsewhere":
                notice = .takenElsewhere
            default:
                if mode == .takeover { notice = nil }
            }
        case let .spot(box):
            aim(at: box)
        case let .focus(editable, box):
            typing = editable && mode == .takeover
            if typing, let box { aim(at: box) }
        case let .ask(ask):
            typing = false
            forgetSmallNotice()
            self.ask = ask
        case let .asked(id, failed):
            if ask?.id == id { ask = nil }
            if sending?.id == id { sending = nil }
            if failed { notice = .notFilled }
        case let .controlEnding(seconds):
            notice = .controlEnding(seconds)
        case let .refused(reason):
            forgetTakingOver()
            if mode == .takeover, reason == Self.notInControlReason {
                mode = .view
                leaveDriving()
            }
            notice = reason == Self.busyReason ? .busy : .refused(reason)
        case let .ended(reason):
            finish(reason)
        }
    }

    public func takeOver(spot: String? = nil, card: String? = nil) async {
        notice = nil
        if let card, card != leftCard {
            leftCard = card
            touched = false
        }
        self.spot = spot
        wantsTakeOver = true
        guard phase == .live, let channel else { return }
        try? await channel.send(spot.map { .takeOver(spot: $0) } ?? .control(.takeover))
    }

    private func forgetTakingOver() {
        wantsTakeOver = false
        spot = nil
    }

    private func drive() async -> BrowserLiveChannel? {
        guard let channel else {
            BrowserLiveSends.shared.unconnected += 1
            return nil
        }
        touched = true
        if mode == .takeover { return channel }
        guard phase == .live, frame != nil, sight?.hasPicture != false else { return nil }
        notice = nil
        mode = .takeover
        do {
            try await channel.send(.control(.takeover))
            return channel
        } catch {
            mode = .view
            leaveDriving()
            return nil
        }
    }

    @discardableResult
    func inOrder(_ touch: @escaping @MainActor (BrowserLiveModel) async -> Void) -> Task<Void, Never> {
        let earlier = lastTouch
        let task = Task { [self] in
            await earlier?.value
            await touch(self)
        }
        lastTouch = task
        return task
    }

    public func reshape(_ screen: OwnerScreen, desk: Bool) async {
        guard let channel = await drive() else { return }
        try? await channel.send(.shape(screen, desk: desk))
    }

    public func openAgain() async {
        notice = nil
        let chosen = sight?.hasPicture == true ? await drive() : channel
        try? await chosen?.send(.openAgain)
    }

    public func giveBack() async {
        guard mode == .takeover else { return }
        await letGo()
        await returnToHimawari()
    }

    public func putAway() async {
        guard leftCard != nil, !touched else { return await giveBack() }
        guard mode == .takeover else { return }
        await letGo()
    }

    private func letGo() async {
        mode = .view
        leaveDriving()
        guard let channel else { return }
        try? await channel.send(.control(.view))
        await askForFrames(on: channel)
    }

    private func leaveDriving() {
        typing = false
        ask = nil
        sending = nil
    }

    private func aim(at box: BrowserLiveBox) {
        zoom = Zoom(box: box, serial: (zoom?.serial ?? 0) + 1)
    }

    private func askForFrames(on channel: BrowserLiveChannel) async {
        guard let size else { return }
        guard mode == .takeover, let frame else {
            try? await channel.send(.frame(size))
            return
        }
        let page = BrowserLiveSize(width: Double(frame.width), height: Double(frame.height), scale: 1, quality: size.quality)
        try? await channel.send(.frame(BrowserLiveSize(width: Double(max(page.maxWidth, size.maxWidth)), height: Double(max(page.maxHeight, size.maxHeight)), scale: 1, quality: size.quality)))
    }

    private func returnToHimawari() async {
        await handBack?(opening)
    }

    public func answer(_ ask: BrowserLiveAsk, with value: String?) async {
        guard self.ask?.id == ask.id else { return }
        self.ask = nil
        try? await channel?.send(.answer(id: ask.id, value: value))
    }

    public func answer(_ ask: BrowserLiveAsk, files: [BrowserLiveFile]) async {
        guard case let .files(wanted) = ask.question, self.ask?.id == ask.id else { return }
        guard !files.isEmpty, files.allSatisfy({ $0.data.count <= wanted.maxBytes }) else {
            await giveUp(ask, files.isEmpty ? nil : .fileTooBig(wanted.maxBytes))
            return
        }
        self.ask = nil
        sending = Sending(id: ask.id, share: 0)
        let total = max(1, files.reduce(0) { $0 + $1.data.count })
        var sent = 0
        do {
            for (index, file) in files.enumerated() {
                for part in file.parts() {
                    guard sending?.id == ask.id, let channel else { return }
                    try await channel.send(.file(id: ask.id, index: index, name: file.name, offset: part.offset, data: part.data))
                    sent += part.data.count
                    if sending?.id == ask.id { sending = Sending(id: ask.id, share: Double(sent) / Double(total)) }
                }
            }
            try await channel?.send(.answer(id: ask.id, value: ""))
        } catch {
            sending = nil
            notice = .notFilled
        }
    }

    public func giveUp(_ ask: BrowserLiveAsk, _ notice: Notice?) async {
        if let notice { self.notice = notice }
        await answer(ask, with: nil)
    }

    private func forgetSmallNotice() {
        switch notice {
        case .notFilled, .fileTooBig: notice = nil
        default: break
        }
    }

    public func tap(x: Double, y: Double) async {
        guard let channel = await drive() else { return }
        forgetSmallNotice()
        await reach(.tap(x: x, y: y), on: channel)
    }

    public func press(_ phase: BrowserLivePress, x: Double, y: Double) async {
        guard phase == .down || mode == .takeover, let channel = await drive() else { return }
        await reach(.press(phase, x: x, y: y), on: channel)
    }

    private func reach(_ touch: BrowserLiveCommand, on channel: BrowserLiveChannel) async {
        do {
            try await channel.send(touch)
            BrowserLiveSends.shared.sent += 1
        } catch {
            BrowserLiveSends.shared.lost += 1
        }
    }

    public func scroll(x: Double, y: Double, dx: Double, dy: Double) async {
        guard let channel = await drive() else { return }
        try? await channel.send(.scroll(x: x, y: y, dx: dx, dy: dy))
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
        self.size = size
        if let channel { await askForFrames(on: channel) }
    }

    private func finish(_ reason: String) {
        mode = .view
        leaveDriving()
        sight = nil
        phase = .ended(reason)
    }

    static func reason(_ error: Error) -> String {
        if let device = error as? DeviceAPIError, case let .server(status, code, _) = device {
            return code ?? "HTTP_\(status)"
        }
        return connectionFailedReason
    }
}
