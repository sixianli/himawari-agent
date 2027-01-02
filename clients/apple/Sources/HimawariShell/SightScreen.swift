#if os(iOS)
import Foundation
import HimawariCore
import UIKit

final class SightScreen: CallCamera, @unchecked Sendable {
    private static let secondsBetweenPictures: TimeInterval = 0.5

    let source = SightSource.screen
    let hasLight = false
    let pictures: AsyncStream<LivePicture>
    private let lens: AsyncStream<LivePicture>.Continuation
    private let recorder: any ScreenNews
    private let lock = NSLock()
    private var newest: RecordedScreen?
    private var working: [Task<Void, Never>] = []
    private var locking: NSObjectProtocol?
    private var closed = false

    init(recorder: any ScreenNews) {
        self.recorder = recorder
        (pictures, lens) = AsyncStream.makeStream(of: LivePicture.self, bufferingPolicy: .bufferingNewest(1))
    }

    static var offered: (@MainActor () -> CallCamera)? {
        #if DEBUG
        if let stage = StagedSenses.launched() { return { SightScreen(recorder: StagedScreen(stage.screen)) } }
        #endif
        #if canImport(ScreenCaptureKit)
        guard #available(iOS 27.0, *) else { return nil }
        return { SightScreen(recorder: ScreenRecorder()) }
        #else
        return nil
        #endif
    }

    func mayLook() async -> Bool {
        #if canImport(ScreenCaptureKit)
        if #available(iOS 27.0, *) { await ScreenShare.makeRoom() }
        #endif
        await recorder.choose()
        for await piece in recorder.news {
            switch piece {
            case .began: return true
            case .notShared, .stopped: return false
            case .screen, .unchanged: continue
            }
        }
        return false
    }

    func open() async throws {
        lock.withLock {
            guard !closed else { return }
            locking = NotificationCenter.default.addObserver(
                forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
                object: nil,
                queue: nil
            ) { [lens] _ in lens.finish() }
            working = [
                Task.detached { [weak self, news = recorder.news] in
                    for await piece in news {
                        switch piece {
                        case let .screen(screen): self?.keep(screen)
                        case .stopped, .notShared: self?.lens.finish()
                        case .began, .unchanged: continue
                        }
                    }
                },
                Task.detached { [weak self] in
                    var drawn: (from: TimeInterval, picture: CapturedPicture)?
                    while !Task.isCancelled {
                        if let screen = self?.latest {
                            if drawn?.from != screen.takenAt { drawn = screen.picture().map { (screen.takenAt, $0) } }
                            if let drawn { self?.lens.yield(ScreenPicture(drawn.picture, seenAt: Date())) }
                        }
                        try? await Task.sleep(for: .seconds(Self.secondsBetweenPictures))
                    }
                },
            ]
        }
    }

    func light(_ on: Bool) {}

    func close() {
        lens.finish()
        let (ending, watching) = lock.withLock {
            closed = true
            newest = nil
            defer { (working, locking) = ([], nil) }
            return (working, locking)
        }
        ending.forEach { $0.cancel() }
        if let watching { NotificationCenter.default.removeObserver(watching) }
        Task { [recorder] in await recorder.stop() }
    }

    private var latest: RecordedScreen? { lock.withLock { newest } }

    private func keep(_ screen: RecordedScreen) {
        lock.withLock { if !closed { newest = screen } }
    }
}
#endif
