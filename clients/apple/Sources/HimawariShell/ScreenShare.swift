#if os(iOS) && canImport(ScreenCaptureKit)
import Foundation
import HimawariCore

@available(iOS 27.0, *)
@MainActor
final class ScreenShare {
    private static weak var current: ScreenShare?

    var ended: (@MainActor () async -> Void)?
    private let choice: PhoneSharingChoice
    private var recorder: ScreenRecorder?
    private var sharing: ScreenSharing?
    private var unused: Task<Void, Never>?

    init(choice: PhoneSharingChoice) {
        self.choice = choice
        Self.current = self
    }

    static func makeRoom() async { await current?.end("another use of the screen") }

    var isOn: Bool { recorder != nil }

    func watchAgain() async -> ScreenRecorder? {
        guard let recorder else { return nil }
        unused?.cancel()
        if recorder.watchAgain() { return recorder }
        await end(recorder.fault ?? "could not watch again")
        return nil
    }

    func ask(within limit: TimeInterval) async throws -> ScreenRecorder {
        let asked = ScreenRecorder()
        asked.choose()
        let late = Task {
            try? await Task.sleep(for: .seconds(limit))
            if !Task.isCancelled { await asked.stop() }
        }
        defer { late.cancel() }
        for await piece in asked.news {
            switch piece {
            case .began:
                recorder = asked
                sharing = ScreenSharing(began: Date())
                return asked
            case .notShared, .stopped:
                await asked.stop()
                throw PhoneErrandOver(end: .notShared)
            case .screen, .unchanged: continue
            }
        }
        throw PhoneErrandOver(end: .notShared)
    }

    func rest() async {
        guard let recorder else { return }
        sharing?.used(at: Date())
        guard choice.staysOn else { return await end("each time") }
        let on = recorder.rest { [weak self] why in Task { @MainActor in await self?.end(why) } }
        guard on, let last = sharing?.endsUnusedAt else { return await end(recorder.fault ?? "gone") }
        unused = Task { [weak self] in
            try? await Task.sleep(for: .seconds(last.timeIntervalSinceNow))
            if !Task.isCancelled { await self?.end("unused") }
        }
    }

    func end(_ why: String) async {
        guard let ending = recorder else { return }
        recorder = nil
        unused?.cancel()
        choice.ended = sharing?.ended(at: Date(), why: why)
        sharing = nil
        await ending.stop()
        await ended?()
    }
}
#endif
