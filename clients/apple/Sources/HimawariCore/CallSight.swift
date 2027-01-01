import Foundation
import Observation

public enum SightSource: Sendable, Equatable {
    case camera
    case screen
}

public protocol CallCamera: AnyObject, Sendable {
    var source: SightSource { get }
    var pictures: AsyncStream<LivePicture> { get }
    var hasLight: Bool { get }
    func mayLook() async -> Bool
    func open() async throws
    func light(_ on: Bool)
    func close()
}

@MainActor
@Observable
public final class CallSight {
    public enum Notice: Sendable, Equatable {
        case cameraDenied
        case cameraFailed
        case notSeen
        case screenFailed
        case screenNotSeen
    }

    public typealias Tell = @Sendable (PictureViewState) async -> Void

    public private(set) var camera: CallCamera?
    public private(set) var hasLight = false
    public private(set) var lit = false
    public private(set) var seeing = false
    public private(set) var sharesScreen = false
    public private(set) var remindsPasswords = false
    public var notice: Notice?

    @ObservationIgnored private let server: LivePictureServer
    @ObservationIgnored private let makeCamera: @MainActor () -> CallCamera
    @ObservationIgnored private let makeScreen: (@MainActor () -> CallCamera)?
    @ObservationIgnored private let takeFirstTime: @MainActor () -> Bool
    @ObservationIgnored private let giveUpSeconds: TimeInterval
    @ObservationIgnored private let reminderSeconds: TimeInterval
    @ObservationIgnored private var line: (callId: String, tell: Tell)?
    @ObservationIgnored private var sender: LivePictureSender?
    @ObservationIgnored private var looking: Task<Void, Never>?
    @ObservationIgnored private var unseen: Task<Void, Never>?
    @ObservationIgnored private var reminding: Task<Void, Never>?
    @ObservationIgnored private var telling: Task<Void, Never>?

    public init(
        server: LivePictureServer,
        camera: @escaping @MainActor () -> CallCamera,
        screen: (@MainActor () -> CallCamera)? = nil,
        takeFirstTime: @escaping @MainActor () -> Bool,
        giveUpSeconds: TimeInterval = 15,
        reminderSeconds: TimeInterval = 6
    ) {
        self.server = server
        makeCamera = camera
        makeScreen = screen
        self.takeFirstTime = takeFirstTime
        self.giveUpSeconds = giveUpSeconds
        self.reminderSeconds = reminderSeconds
    }

    public var isOpen: Bool { camera != nil }
    public var offersScreen: Bool { makeScreen != nil }

    public func toggle() {
        isOpen ? close() : open()
    }

    public func open(_ source: SightSource = .camera) {
        guard !isOpen, line != nil, let make = source == .camera ? makeCamera : makeScreen else { return }
        notice = nil
        let camera = make()
        self.camera = camera
        tell(.opened)
        looking = Task { [weak self] in
            guard await camera.mayLook() else {
                self?.lose(camera, source == .camera ? .cameraDenied : nil)
                return
            }
            guard !Task.isCancelled else { return }
            do {
                try await camera.open()
            } catch {
                self?.lose(camera, source == .camera ? .cameraFailed : .screenFailed)
                return
            }
            guard self?.opened(camera) == true else {
                camera.close()
                return
            }
            for await picture in camera.pictures { await self?.sender?.offer(picture) }
            self?.lose(camera, nil)
        }
    }

    public func close() {
        guard let camera else { return }
        self.camera = nil
        looking?.cancel()
        looking = nil
        camera.close()
        hasLight = false
        lit = false
        sharesScreen = false
        reminding?.cancel()
        remindsPasswords = false
        stopSending()
    }

    public func toggleLight() {
        guard let camera, hasLight else { return }
        lit.toggle()
        camera.light(lit)
    }

    func follow(callId: String?, tell: @escaping Tell) {
        guard callId != line?.callId else { return }
        line = callId.map { ($0, tell) }
        guard isOpen else { return }
        if let sender { Task { await sender.abandon() } }
        sender = nil
        seeing = false
        self.tell(.opened)
        startSending()
    }

    func hungUp() {
        close()
        line = nil
    }

    private func opened(_ camera: CallCamera) -> Bool {
        guard self.camera === camera else { return false }
        hasLight = camera.hasLight
        sharesScreen = camera.source == .screen
        startSending()
        if !sharesScreen, takeFirstTime() { remind() }
        return true
    }

    private func remind() {
        remindsPasswords = true
        reminding = Task { [weak self, reminderSeconds] in
            try? await Task.sleep(for: .seconds(reminderSeconds))
            if !Task.isCancelled { self?.remindsPasswords = false }
        }
    }

    private func lose(_ camera: CallCamera, _ notice: Notice?) {
        guard self.camera === camera else { return }
        close()
        self.notice = notice
    }

    private func startSending() {
        guard sender == nil else { return }
        waitToBeSeen()
        guard let line else { return }
        let sender = LivePictureSender(callId: line.callId, server: server, tell: line.tell)
        self.sender = sender
        Task { [weak self] in
            for await news in sender.news { self?.hear(news, from: sender) }
        }
    }

    private func stopSending() {
        unseen?.cancel()
        unseen = nil
        seeing = false
        guard let sender else {
            tell(.closed)
            return
        }
        self.sender = nil
        inTurn { await sender.stop() }
    }

    private func tell(_ state: PictureViewState) {
        guard let line else { return }
        inTurn { await line.tell(state) }
    }

    private func inTurn(_ step: @escaping @Sendable () async -> Void) {
        telling = Task { [telling] in
            await telling?.value
            await step()
        }
    }

    private func hear(_ news: LivePictureSender.News, from sender: LivePictureSender) {
        guard self.sender === sender else { return }
        switch news {
        case .seen:
            unseen?.cancel()
            unseen = nil
            seeing = true
        case .trouble:
            seeing = false
            waitToBeSeen()
        case .refused:
            seeing = false
            self.sender = nil
            waitToBeSeen()
        }
    }

    private func waitToBeSeen() {
        guard unseen == nil, let camera else { return }
        unseen = Task { [weak self, giveUpSeconds] in
            try? await Task.sleep(for: .seconds(giveUpSeconds))
            guard !Task.isCancelled else { return }
            self?.lose(camera, camera.source == .camera ? .notSeen : .screenNotSeen)
        }
    }
}
